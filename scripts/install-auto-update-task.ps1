# Registers the scheduled task NASAgentPro-AutoUpdate for this user: it runs scripts/auto-update.ps1 every 10 minutes (and at logon).
# The script is copied to %LOCALAPPDATA%\NAS Agent Pro so the task does not depend on a source checkout.
# Usage (PowerShell, no administrator rights needed): .\scripts\install-auto-update-task.ps1 [-Remove]
param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$taskName = 'NASAgentPro-AutoUpdate'

if ($Remove) {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "removed $taskName"
  exit 0
}

$stateDir = Join-Path $env:LOCALAPPDATA 'NAS Agent Pro'
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
$source = Join-Path $PSScriptRoot 'auto-update.ps1'
$target = Join-Path $stateDir 'auto-update.ps1'
Copy-Item $source $target -Force

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $target)
$triggers = @(
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10) -RepetitionDuration (New-TimeSpan -Days 3650)),
  (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME)
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Settings $settings -Description 'Installs the newest NAS Agent Pro development build from GitHub (sufyanaser/NAS-Agent-Pro).' -Force | Out-Null
Write-Output "registered $taskName (every 10 minutes and at logon); script: $target"
