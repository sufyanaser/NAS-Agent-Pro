# Signs files with Authenticode. Two providers:
#   store    (default) the owner's code-signing certificate from Cert:\CurrentUser\My, via Set-AuthenticodeSignature. The private key never
#            leaves the store (a hardware token or cloud HSM that exposes its certificate there works the same way); no password is handled.
#   artifact Microsoft Artifact Signing (formerly Trusted Signing) via signtool.exe and the Azure code-signing dlib. Authentication comes from
#            the Azure credential chain on this PC (az login, environment, or managed identity); no secret is passed on this command line.
# -RequireTrusted (always on for artifact): after signing, Windows must report the signature Valid, i.e. a chain to a root this PC trusts.
# Usage: powershell -File sign.ps1 -Files 'a.exe;b.exe' [-Provider store|artifact] [-Thumbprint <sha1>] [-TimestampUrl <url>] [-NoTimestamp]
#        [-RequireTrusted] [-SignToolPath <signtool.exe>] [-DlibPath <Azure.CodeSigning.Dlib.dll>] [-MetadataPath <metadata.json>]
param(
  [Parameter(Mandatory = $true)][string]$Files,   # ';'-separated list
  [ValidateSet('store', 'artifact')][string]$Provider = $(if ($env:NAS_SIGN_PROVIDER) { $env:NAS_SIGN_PROVIDER } else { 'store' }),
  [string]$Thumbprint = $env:NAS_SIGN_THUMBPRINT,
  [string]$TimestampUrl = '',
  [switch]$NoTimestamp,
  [switch]$RequireTrusted,
  [string]$SignToolPath = $env:NAS_SIGNTOOL,
  [string]$DlibPath = $env:NAS_SIGN_DLIB,
  [string]$MetadataPath = $env:NAS_SIGN_METADATA
)
$ErrorActionPreference = 'Stop'
$list = @($Files -split ';' | Where-Object { $_ })
foreach ($f in $list) { if (-not (Test-Path -LiteralPath $f)) { Write-Output ('SIGN_ERROR file not found: ' + $f); exit 4 } }

if ($Provider -eq 'artifact') {
  $RequireTrusted = $true
  if ($NoTimestamp) { Write-Output 'SIGN_ERROR artifact signing requires a timestamp (its certificates are valid for 72 hours)'; exit 6 }
  if (-not $TimestampUrl) { $TimestampUrl = 'http://timestamp.acs.microsoft.com' }
  foreach ($pair in @(@('signtool.exe (-SignToolPath / NAS_SIGNTOOL)', $SignToolPath), @('Azure.CodeSigning.Dlib.dll (-DlibPath / NAS_SIGN_DLIB)', $DlibPath), @('metadata.json (-MetadataPath / NAS_SIGN_METADATA)', $MetadataPath))) {
    if (-not $pair[1] -or -not (Test-Path -LiteralPath $pair[1])) { Write-Output ('SIGN_ERROR artifact signing needs ' + $pair[0]); exit 6 }
  }
  $out = & $SignToolPath sign /v /fd SHA256 /tr $TimestampUrl /td SHA256 /dlib $DlibPath /dmdf $MetadataPath @list 2>&1
  if ($LASTEXITCODE -ne 0) { Write-Output ('SIGN_ERROR signtool exit ' + $LASTEXITCODE + ': ' + (($out | Select-Object -Last 5) -join ' ')); exit 7 }
}
else {
  if (-not $TimestampUrl) { $TimestampUrl = 'http://timestamp.digicert.com' }
  $certs = @(Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.EnhancedKeyUsageList.ObjectId -contains '1.3.6.1.5.5.7.3.3' -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) })
  if ($Thumbprint) { $certs = @($certs | Where-Object { $_.Thumbprint -eq $Thumbprint }) }
  else { $certs = @($certs | Where-Object { $_.Subject -like 'CN=Sufyan Nasser Ali*' }) }
  if ($certs.Count -lt 1) { Write-Output 'SIGN_ERROR no matching code-signing certificate'; exit 3 }
  $cert = $certs | Sort-Object NotAfter -Descending | Select-Object -First 1
  foreach ($f in $list) {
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
  }
}

foreach ($f in $list) {
  $v = Get-AuthenticodeSignature -FilePath $f
  if (-not $v -or -not $v.SignerCertificate -or $v.Status -eq 'NotSigned' -or $v.Status -eq 'HashMismatch' -or $v.Status -eq 'NotSupportedFileFormat' -or $v.Status -eq 'Incompatible') {
    Write-Output ('SIGN_ERROR signature verification failed for ' + $f + ' | status=' + $v.Status + ' | message=' + $v.StatusMessage)
    exit 4
  }
  if ($RequireTrusted -and $v.Status -ne 'Valid') {
    Write-Output ('SIGN_ERROR signature does not chain to a trusted root for ' + $f + ' | status=' + $v.Status + ' | message=' + $v.StatusMessage)
    exit 8
  }
  if (-not $NoTimestamp -and -not $v.TimeStamperCertificate) {
    Write-Output ('SIGN_ERROR missing timestamp after signing ' + $f + ' (pass -NoTimestamp to allow untimestamped signing)')
    exit 5
  }
  Write-Output ('SIGNED ' + $f + ' | provider=' + $Provider + ' | status=' + $v.Status + ' | signer=' + $v.SignerCertificate.Subject + ' | timestamp=' + [bool]$v.TimeStamperCertificate)
}
