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
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
# Battery and idle rules are switched off: on a laptop or behind a UPS the defaults refuse to start the task or stop it.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DontStopOnIdleEnd -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
if ($StartNow) { Start-ScheduledTask -TaskName $taskName }
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName,State
