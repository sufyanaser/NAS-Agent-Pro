param(
  [Parameter(Mandatory=$true)][string]$ConfigPath,
  [switch]$StartNow
)

$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$cli = Join-Path $project 'dist\src\cli.js'
$config = [IO.Path]::GetFullPath($ConfigPath)
if (!(Test-Path -LiteralPath $cli -PathType Leaf)) { throw 'Build the project before installing the task.' }
if (!(Test-Path -LiteralPath $config -PathType Leaf)) { throw 'Configuration file does not exist.' }
$node = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = 'NASAgentPro-Daemon'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing) {
  $expected = [IO.Path]::GetFullPath($node)
  $actual = [IO.Path]::GetFullPath($existing.Actions[0].Execute)
  if ($actual -ne $expected) { throw "Task $taskName exists with a different executable." }
}
$args = '"{0}" daemon --config "{1}"' -f $cli, $config
$action = New-ScheduledTaskAction -Execute $node -Argument $args -WorkingDirectory $project
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
# Watchdog: "restart on failure" does not fire when the daemon process is killed or crashes (the task just ends as Ready, measured on
# 2026-11-25: no restart in 300 s). A repeating trigger starts the task again within 5 minutes if it is not running; with
# MultipleInstances IgnoreNew a running daemon is left alone. To stop the daemon for good, use Disable-ScheduledTask, not Stop-ScheduledTask.
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
# Battery and idle rules are switched off: on a laptop or behind a UPS the defaults refuse to start the task or stop it.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DontStopOnIdleEnd -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($trigger, $watchdog) -Principal $principal -Settings $settings -Force | Out-Null
if ($StartNow) { Start-ScheduledTask -TaskName $taskName }
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName,State
