# Usage: pwsh -File scripts/verify-installer-folders.ps1 -Setup release\NAS-Agent-Pro-Setup-<version>.exe
# Cases: fresh install and upgrade at a deep custom path with spaces, a locked stale backup folder, reinstall over kept data,
# an unrelated folder that imitates the layout, no duplicate task, no uninstall entry left, the real identity files unchanged.
# Installer folder scenarios against the built installer. Every folder is under a new test root with spaces; no autostart, no shortcuts,
# no launch. Each test copy is removed with its own uninstaller at the end. Real state files are hashed before and after.
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'
$results = New-Object System.Collections.Generic.List[string]
function Check($ok, $name) { $script:results.Add(($(if ($ok) { 'PASS' } else { 'FAIL' })) + '  ' + $name) }
function Install($dir) { $p = Start-Process -FilePath $Setup -ArgumentList "/S `"/D=$dir`" /noshortcuts /nolaunch" -PassThru; [void]$p.WaitForExit(600000); return $p.ExitCode }
function Uninstall($dir) { $p = Start-Process -FilePath (Join-Path $dir 'Uninstall.exe') -ArgumentList '/S' -PassThru; [void]$p.WaitForExit(300000); Start-Sleep 1; $end = (Get-Date).AddMinutes(3); while ((Get-Date) -lt $end -and (Get-Process | Where-Object { $_.ProcessName -like 'NASAgentPro-uninstall-*' })) { Start-Sleep 1 }; Start-Sleep 2; return $p.ExitCode } # the uninstaller re-runs from a TEMP copy so it can remove its own folder
function Location { try { (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\NASAgentPro').InstallLocation } catch { $null } }
function Tasks { @(Get-ScheduledTask | Where-Object TaskName -eq 'NASAgentPro-Daemon').Count }
function Get-Sha($f) { (Get-FileHash -LiteralPath $f).Hash }

$state = Join-Path $env:LOCALAPPDATA 'NAS Agent Pro\state'
$stateFiles = @(Get-ChildItem $state -File | Where-Object Name -match 'permissions|device|identity|remote|approv')
$before = @{}; foreach ($f in $stateFiles) { $before[$f.FullName] = Get-Sha $f.FullName }

$root = Join-Path $env:TEMP ('nas installer scenarios ' + [guid]::NewGuid().ToString('N').Substring(0, 6))
New-Item -ItemType Directory $root | Out-Null
$fresh = Join-Path $root 'Custom Path With Spaces\NAS Agent Pro'
$unrelated = Join-Path $root 'Unrelated Folder'

# 1. Fresh install to a custom path with spaces
Check ((Install $fresh) -eq 0) 'fresh install exit 0'
Check ((Test-Path (Join-Path $fresh 'VERSION.json')) -and -not (Test-Path (Join-Path $fresh 'NAS Agent Pro'))) 'fresh install lands in the custom folder, not nested'
Check ((Location) -eq $fresh) 'uninstall entry points at the custom folder'
$cfg = Join-Path $fresh 'data\config.json'
Add-Content -LiteralPath $cfg -Value ' ' # an owner edit, so a reset to defaults would be visible
$cfgHash = Get-Sha $cfg

# 2. Upgrade the existing installation in place
Check ((Install $fresh) -eq 0) 'upgrade exit 0'
Check (-not (Test-Path (Join-Path $fresh 'NAS Agent Pro'))) 'upgrade does not nest a copy'
Check ((Get-Sha $cfg) -eq $cfgHash) 'upgrade keeps the owner settings byte for byte'

# 2b. An earlier backup folder that cannot be deleted (a file held open) must not block an upgrade
$stale = Join-Path $fresh '.rollback\app'; New-Item -ItemType Directory $stale -Force | Out-Null
$lockFile = Join-Path $stale 'held.bin'; Set-Content -LiteralPath $lockFile -Value 'x'
$lock = [IO.File]::Open($lockFile, 'Open', 'Read', 'None')
try { Check ((Install $fresh) -eq 0) 'upgrade succeeds while a stale backup folder is locked'; Check ((Test-Path (Join-Path $fresh 'VERSION.json')) -and (Test-Path (Join-Path $fresh 'app'))) 'program present after that upgrade' }
finally { $lock.Dispose() }
Check ((Get-Sha $cfg) -eq $cfgHash) 'settings unchanged after that upgrade'
Check ((Install $fresh) -eq 0 -and @(Get-ChildItem -LiteralPath $fresh -Directory -Force | Where-Object { $_.Name -like '.rollback*' -or $_.Name -like '.rb-*' }).Count -eq 0) 'next upgrade clears the released backup folders'

# 3. Uninstall keeping data, then reinstall into the same folder
Check ((Uninstall $fresh) -eq 0) 'uninstall (keep data) exit 0'
Check ((-not (Test-Path (Join-Path $fresh 'app'))) -and (Test-Path $cfg)) 'uninstall removed the program and kept data'
Check ($null -eq (Location)) 'uninstall entry removed'
Check ((Install $fresh) -eq 0) 'reinstall after uninstall exit 0'
Check ((Test-Path (Join-Path $fresh 'VERSION.json')) -and -not (Test-Path (Join-Path $fresh 'NAS Agent Pro'))) 'reinstall goes back into the kept folder, not nested'
Check ((Get-Sha $cfg) -eq $cfgHash) 'reinstall keeps the retained settings byte for byte'

# 4. Unrelated folder that imitates the layout but belongs to something else
New-Item -ItemType Directory (Join-Path $unrelated 'data'), (Join-Path $unrelated 'logs') | Out-Null
Set-Content -LiteralPath (Join-Path $unrelated 'data\config.json') -Value '{ "stateDir": "C:\\SomeOtherApp\\state" }'
Set-Content -LiteralPath (Join-Path $unrelated 'data\config.example.json') -Value '{}'
Set-Content -LiteralPath (Join-Path $unrelated 'notes.txt') -Value 'someone else''s file'
$foreign = @{}; foreach ($f in Get-ChildItem $unrelated -Recurse -File) { $foreign[$f.FullName] = Get-Sha $f.FullName }
Check ((Install $unrelated) -eq 0) 'install into an unrelated folder exit 0'
$sub = Join-Path $unrelated 'NAS Agent Pro'
Check ((Test-Path (Join-Path $sub 'VERSION.json')) -and -not (Test-Path (Join-Path $unrelated 'VERSION.json')) -and -not (Test-Path (Join-Path $unrelated 'app'))) 'unrelated folder not claimed: install goes into its own subfolder'
Check (@($foreign.Keys | Where-Object { -not (Test-Path -LiteralPath $_) -or (Get-Sha $_) -ne $foreign[$_] }).Count -eq 0) 'files in the unrelated folder untouched'
Check ((Uninstall $sub) -eq 0) 'remove the unrelated-folder test copy'

# Cleanup of the remaining test copy, then the whole picture
Check ((Install $fresh) -eq 0 -and (Uninstall $fresh) -eq 0) 'final test copy removed with its own uninstaller'
Check ((Tasks) -eq 0) 'no NASAgentPro-Daemon task created by any scenario (no autostart asked)'
Check ($null -eq (Location)) 'no uninstall entry left'
$changed = @($before.Keys | Where-Object { (Get-Sha $_) -ne $before[$_] })
Check ($changed.Count -eq 0) ('real identity and permissions files unchanged (' + $before.Count + ' files)')
Remove-Item -LiteralPath $root -Recurse -Force
$results
'Exit Code: ' + $(if ($results -match '^FAIL') { 1 } else { 0 })
'=== End Report ==='
