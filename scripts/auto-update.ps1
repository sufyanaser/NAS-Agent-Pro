# Installs the newest development build of NAS Agent Pro on this PC when GitHub has one.
# Runs from the scheduled task NASAgentPro-AutoUpdate (scripts/install-auto-update-task.ps1) every 10 minutes.
# It reads the rolling release "latest-build" of sufyanaser/NAS-Agent-Pro (published by .github/workflows/build-installer.yml on every push),
# compares its commit with the commit of the installed copy (VERSION.json), checks the SHA-256, then installs silently.
# -DryRun only reports what it would do. Nothing is installed or stopped in that mode.
param(
  [string]$Repo = 'sufyanaser/NAS-Agent-Pro',
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\NAS Agent Pro'),
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$stateDir = Join-Path $env:LOCALAPPDATA 'NAS Agent Pro'
$logFile = Join-Path $stateDir 'logs\auto-update.log'
New-Item -ItemType Directory -Force -Path (Split-Path $logFile) | Out-Null

function Write-Log([string]$Message) {
  $line = '{0} {1}' -f (Get-Date -Format 's'), $Message
  Add-Content -Path $logFile -Value $line -Encoding UTF8
  Write-Output $line
}

# A simple lock so two runs (for example a slow install and the next timer) never overlap.
$lockPath = Join-Path $stateDir 'auto-update.lock'
if (Test-Path $lockPath) {
  $age = (Get-Date) - (Get-Item $lockPath).LastWriteTime
  if ($age.TotalMinutes -lt 45) { Write-Log 'another update is running; skipped'; exit 0 }
}
Set-Content -Path $lockPath -Value $PID

try {
  $versionFile = Join-Path $InstallDir 'VERSION.json'
  $installed = if (Test-Path $versionFile) { Get-Content $versionFile -Raw | ConvertFrom-Json } else { $null }
  $installedCommit = if ($installed) { [string]$installed.commit } else { '' }

  $release = gh release view latest-build -R $Repo --json body,tagName,publishedAt | ConvertFrom-Json
  $remote = @{}
  foreach ($line in ($release.body -split "`n")) {
    if ($line -match '^(\w+)=(.*)$') { $remote[$matches[1]] = $matches[2].Trim() }
  }
  $remoteCommit = [string]$remote['commit']
  if (-not $remoteCommit) { Write-Log 'latest-build has no commit; skipped'; exit 0 }

  if ($installedCommit -and $remoteCommit.StartsWith($installedCommit, [StringComparison]::OrdinalIgnoreCase)) {
    Write-Log "up to date ($installedCommit)"
    exit 0
  }
  if ($installedCommit -and $installedCommit.StartsWith($remoteCommit.Substring(0, [Math]::Min(7, $remoteCommit.Length)), [StringComparison]::OrdinalIgnoreCase)) {
    Write-Log "up to date ($installedCommit)"
    exit 0
  }

  Write-Log "new build $($remote['version']) at $remoteCommit (installed: $installedCommit)"
  if ($DryRun) { Write-Log 'dry run: nothing downloaded or installed'; exit 0 }

  $work = Join-Path $stateDir ('update-' + $remoteCommit.Substring(0, [Math]::Min(7, $remoteCommit.Length)))
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $work | Out-Null
  gh release download latest-build -R $Repo -D $work -p 'NAS-Agent-Pro-Setup-latest.exe' -p 'latest-build.sha256' | Out-Null

  $setup = Join-Path $work 'NAS-Agent-Pro-Setup-latest.exe'
  $expected = ((Get-Content (Join-Path $work 'latest-build.sha256') -Raw).Trim() -split '\s+')[0]
  $actual = (Get-FileHash $setup -Algorithm SHA256).Hash
  if ($actual -ne $expected.ToUpperInvariant()) { throw "SHA-256 mismatch: expected $expected, got $actual" }
  Write-Log 'checksum OK'

  # Stop the running copy from the installed folder, so the installer can replace its files.
  $running = Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) }
  $wasRunning = [bool]$running
  $running | ForEach-Object { Write-Log "stopping $($_.ProcessName) ($($_.Id))"; Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 3

  Write-Log "installing into $InstallDir"
  # One argument string: an array would split "NAS Agent Pro" at the space and the installer would write into "...\Programs\NAS".
  $proc = Start-Process -FilePath $setup -ArgumentList ('/S "/D={0}" /nolaunch /noshortcuts' -f $InstallDir) -PassThru -Wait
  if ($proc.ExitCode -ne 0) { throw "installer exited with $($proc.ExitCode)" }
  Write-Log 'installed'

  if ($wasRunning) {
    $launcher = Join-Path $InstallDir 'NAS Agent Pro.exe'
    if (Test-Path $launcher) { Start-Process -FilePath $launcher; Write-Log 'started the new copy' }
  }
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
} catch {
  Write-Log ('FAILED: ' + $_.Exception.Message)
  exit 1
} finally {
  Remove-Item $lockPath -Force -ErrorAction SilentlyContinue
}
