# Signs files with the owner's code-signing certificate from Cert:\CurrentUser\My. The private key never leaves the store; no password is handled.
# Usage: powershell -File sign.ps1 -Files 'a.exe;b.exe' [-Thumbprint <sha1>] [-TimestampUrl <url>] [-NoTimestamp]
param(
  [Parameter(Mandatory = $true)][string]$Files,   # ';'-separated list
  [string]$Thumbprint = $env:NAS_SIGN_THUMBPRINT,
  [string]$TimestampUrl = 'http://timestamp.digicert.com',
  [switch]$NoTimestamp
)
$ErrorActionPreference = 'Stop'
$certs = @(Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.EnhancedKeyUsageList.ObjectId -contains '1.3.6.1.5.5.7.3.3' -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) })
if ($Thumbprint) { $certs = @($certs | Where-Object { $_.Thumbprint -eq $Thumbprint }) }
else { $certs = @($certs | Where-Object { $_.Subject -like 'CN=Sufyan Nasser Ali*' }) }
if ($certs.Count -lt 1) { Write-Output 'SIGN_ERROR no matching code-signing certificate'; exit 3 }
$cert = $certs | Sort-Object NotAfter -Descending | Select-Object -First 1
foreach ($f in ($Files -split ';' | Where-Object { $_ })) {
  if (-not (Test-Path -LiteralPath $f)) { Write-Output ('SIGN_ERROR file not found: ' + $f); exit 4 }
  if ($NoTimestamp) {
    $r = Set-AuthenticodeSignature -FilePath $f -Certificate $cert -HashAlgorithm SHA256 -ErrorAction Stop
  }
  else {
    $r = Set-AuthenticodeSignature -FilePath $f -Certificate $cert -HashAlgorithm SHA256 -TimestampServer $TimestampUrl -ErrorAction Stop
    if (-not $r -or -not $r.TimeStamperCertificate) {
      Write-Output ('SIGN_ERROR timestamping failed for ' + $f + ' (status=' + $r.Status + '; pass -NoTimestamp to allow untimestamped signing)')
      exit 5
    }
  }
  $v = Get-AuthenticodeSignature -FilePath $f
  if (-not $v -or -not $v.SignerCertificate -or $v.Status -eq 'NotSigned' -or $v.Status -eq 'HashMismatch' -or $v.Status -eq 'NotSupportedFileFormat' -or $v.Status -eq 'Incompatible') {
    Write-Output ('SIGN_ERROR signature verification failed for ' + $f + ' | status=' + $v.Status + ' | message=' + $v.StatusMessage)
    exit 4
  }
  if (-not $NoTimestamp -and -not $v.TimeStamperCertificate) {
    Write-Output ('SIGN_ERROR missing timestamp after signing ' + $f + ' (pass -NoTimestamp to allow untimestamped signing)')
    exit 5
  }
  Write-Output ('SIGNED ' + $f + ' | status=' + $v.Status + ' | signer=' + $v.SignerCertificate.Subject + ' | timestamp=' + [bool]$v.TimeStamperCertificate)
}
