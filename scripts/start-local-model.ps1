# Starts the optional local model for NAS Agent Pro on a fixed loopback port.
# It reuses the llama-server runtime and the model file that OpenClaw already installed. It reads OpenClaw's
# state file and changes nothing of OpenClaw's: no download, no second copy, no edit of its configuration.
# OpenClaw runs its own instance on its own port with its own key; this one is separate and has no key,
# so it listens on 127.0.0.1 only.
param(
  [int]$Port = 4397,
  [int]$ContextSize = 32768,
  [string]$Alias = 'bonsai-2-27b',
  [string]$LogDirectory = (Join-Path $PSScriptRoot '..\data\local-model'),
  [switch]$Stop
)
$ErrorActionPreference = 'Stop'
$pidFile = Join-Path $LogDirectory 'llama-server.pid'
if ($Stop) {
  if (Test-Path $pidFile) {
    $id = [int](Get-Content $pidFile)
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'llama-server') { Stop-Process -Id $id; "stopped $id" } else { 'not running' }
    Remove-Item $pidFile
  } else { 'not running' }
  exit 0
}
$localAi = Join-Path $env:LOCALAPPDATA 'OpenClawTray\LocalAI'
$state = Get-Content (Join-Path $localAi 'state.json') -Raw | ConvertFrom-Json
$server = Join-Path $localAi $state.executablePath
$model = $state.cachedModelPath
if (-not (Test-Path $model)) { $model = Join-Path $localAi $state.modelPath }
if (-not (Test-Path $server)) { throw "llama-server not found at $server" }
if (-not (Test-Path $model)) { throw 'Model file not found' }
if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) { throw "Port $Port is already in use" }
New-Item -ItemType Directory -Force -Path $LogDirectory | Out-Null
$arguments = @('--model', "`"$model`"", '--alias', $Alias, '--host', '127.0.0.1', '--port', $Port, '--ctx-size', $ContextSize,
  '--n-gpu-layers', 'all', '--flash-attn', 'on', '--parallel', '1', '--jinja', '--reasoning', 'on', '--reasoning-format', 'deepseek',
  '--temp', '1', '--top-k', '20', '--top-p', '0.95', '--min-p', '0.05')
$process = Start-Process -FilePath $server -ArgumentList $arguments -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput (Join-Path $LogDirectory 'stdout.log') -RedirectStandardError (Join-Path $LogDirectory 'stderr.log')
Set-Content -Path $pidFile -Value $process.Id
for ($i = 0; $i -lt 90; $i++) {
  Start-Sleep -Seconds 2
  if ($process.HasExited) { throw "llama-server exited with code $($process.ExitCode); see $LogDirectory" }
  try { if ((Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$Port/health" -TimeoutSec 3).StatusCode -eq 200) { "ready pid $($process.Id) http://127.0.0.1:$Port/v1 model $Alias context $ContextSize"; exit 0 } } catch { }
}
throw 'llama-server did not become ready in 180 seconds'
