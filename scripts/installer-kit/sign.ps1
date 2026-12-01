# Signs files with the owner's code-signing certificate from Cert:\CurrentUser\My. The private key never leaves the store; no password is handled.
# Usage: powershell -File sign.ps1 -Files 'a.exe;b.exe' [-Thumbprint <sha1>] [-TimestampUrl <url>] [-NoTimestamp]
param(
  [Parameter(Mandatory = $true)][string]$Files,   # ';'-separated list
  [string]$Thumbprint = $env:NAS_SIGN_THUMBPRINT,
  [string]$TimestampUrl = 'http://timestamp.digicert.com',
  [switch]$NoTimestamp
)
$ErrorActionPreference = 'Continue'
$certs = @(Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.EnhancedKeyUsageList.ObjectId -contains '1.3.6.1.5.5.7.3.3' -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) })
if ($Thumbprint) { $certs = @($certs | Where-Object { $_.Thumbprint -eq $Thumbprint }) }
else { $certs = @($certs | Where-Object { $_.Subject -like 'CN=Sufyan Nasser Ali*' }) }
if ($certs.Count -lt 1) { Write-Output 'SIGN_ERROR no matching code-signing certificate'; exit 3 }
$cert = $certs | Sort-Object NotAfter -Descending | Select-Object -First 1
$timestamped = $false
foreach ($f in ($Files -split ';' | Where-Object { $_ })) {
  $r = $null
  if (-not $NoTimestamp) { $r = Set-AuthenticodeSignature -FilePath $f -Certificate $cert -HashAlgorithm SHA256 -TimestampServer $TimestampUrl -ErrorAction SilentlyContinue }
  if ($r -and $r.SignerCertificate -and $r.TimeStamperCertificate) { $timestamped = $true }
  else { $r = Set-AuthenticodeSignature -FilePath $f -Certificate $cert -HashAlgorithm SHA256 -ErrorAction Stop }
  $v = Get-AuthenticodeSignature -FilePath $f
  Write-Output ('SIGNED ' + $f + ' | status=' + $v.Status + ' | signer=' + $v.SignerCertificate.Subject + ' | timestamp=' + [bool]$v.TimeStamperCertificate)
}
