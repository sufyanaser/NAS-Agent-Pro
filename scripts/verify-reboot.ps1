<#
Checks that the daemon came back by itself after a Windows restart and that queued work survived.
  1. Before restarting:  .\scripts\verify-reboot.ps1 -ConfigPath data\config.json -Arm
  2. Restart Windows and sign in. Start nothing by hand.
  3. After sign-in:      .\scripts\verify-reboot.ps1 -ConfigPath data\config.json
Diagnostic only, except that -Arm sets the halt switch and queues one verify_file task, and the check run clears the switch.
The report goes to %TEMP% and to the clipboard.
#>
param([Parameter(Mandatory=$true)][string]$ConfigPath, [switch]$Arm)
$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$config = [IO.Path]::GetFullPath($ConfigPath)
$cli = Join-Path $project 'dist\src\cli.js'
$marker = Join-Path $env:TEMP 'nas-agent-reboot-marker.json'
$report = Join-Path $env:TEMP ("nas-agent-reboot-report-{0:yyyyMMdd-HHmmss}.txt" -f (Get-Date))
$lines = New-Object System.Collections.Generic.List[string]
function Add-Line([string]$text) { $lines.Add($text); Write-Output $text }
function Invoke-Cli { & node $cli @args --config $config }
Add-Line "NAS Agent Pro reboot verification  $(Get-Date -Format s)"
try {
  $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
  if ($Arm) {
    Invoke-Cli halt | Out-Null
    $source = Join-Path $project 'package.json'
    $payload = @{ kind = 'verify_file'; source = $source } | ConvertTo-Json -Compress
    $id = ((Invoke-Cli submit $payload) | ConvertFrom-Json).id
    @{ id = $id; armedAt = (Get-Date).ToString('o'); bootAtArm = $boot.ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $marker -Encoding utf8
    Add-Line "ARMED  task $id is queued behind the halt switch. Restart Windows, sign in, then run this script without -Arm."
  } else {
    if (!(Test-Path -LiteralPath $marker)) { throw 'Not armed. Run with -Arm before restarting.' }
    $armed = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
    $rebooted = $boot -gt [datetime]$armed.armedAt
    Add-Line ("{0}  Windows restarted after arming (boot {1:s})" -f $(if ($rebooted) {'PASS'} else {'FAIL'}), $boot)
    $task = Get-ScheduledTask -TaskName 'NASAgentPro-Daemon'
    $info = Get-ScheduledTaskInfo -TaskName 'NASAgentPro-Daemon'
    Add-Line ("{0}  scheduled task is Running (state {1})" -f $(if ($task.State -eq 'Running') {'PASS'} else {'FAIL'}), $task.State)
    Add-Line ("{0}  task started by itself after boot (last run {1:s})" -f $(if ($info.LastRunTime -gt $boot) {'PASS'} else {'FAIL'}), $info.LastRunTime)
    $before = (Invoke-Cli status $armed.id) | ConvertFrom-Json
    Add-Line ("{0}  queued task survived the restart (status {1})" -f $(if ($before.status -eq 'queued') {'PASS'} else {'FAIL'}), $before.status)
    Invoke-Cli resume | Out-Null
    $after = $before
    for ($i = 0; $i -lt 40 -and $after.status -in 'queued','running'; $i++) { Start-Sleep -Milliseconds 500; $after = (Invoke-Cli status $armed.id) | ConvertFrom-Json }
    Add-Line ("{0}  task completed after resume (status {1})" -f $(if ($after.status -eq 'succeeded') {'PASS'} else {'FAIL'}), $after.status)
    try { $remote = (Invoke-Cli remote-status) | ConvertFrom-Json; Add-Line ("{0}  relay tunnel reconnected" -f $(if ($remote.deviceConnected) {'PASS'} else {'FAIL'})) }
    catch { Add-Line "SKIPPED  relay tunnel (remote not configured or unreachable): $($_.Exception.Message)" }
    Remove-Item -LiteralPath $marker -Force
  }
} catch { Add-Line "ERROR  $($_.Exception.Message)" }
Add-Line "Git: $(git -C $project status --short --branch 2>&1 | Select-Object -First 1)"
Add-Line '=== End Report ==='
$lines | Set-Content -LiteralPath $report -Encoding utf8
$lines -join "`r`n" | Set-Clipboard
Write-Output "Report: $report (copied to clipboard)"
