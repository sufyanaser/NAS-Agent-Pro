# Backs up the code-signing key to a password-protected PFX. Run it yourself: you type the password, nothing stores or sends it.
# Keep the PFX offline (USB drive or a password manager vault). Never send it, never commit it.
param(
  [string]$Thumbprint = 'EFF3F5D5A663684C329A5355679DE66E12C0DF23',
  [string]$OutDir = [Environment]::GetFolderPath('Desktop')
)
$ErrorActionPreference = 'Stop'
$c = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Thumbprint -eq $Thumbprint }
if (-not $c -or -not $c.HasPrivateKey) { Write-Host 'Signing certificate with private key not found in CurrentUser\My.' -ForegroundColor Red; exit 1 }
function Plain([securestring]$s) { $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) } }
$p1 = Read-Host 'Choose a password for the backup file (12+ characters)' -AsSecureString
$p2 = Read-Host 'Repeat the password' -AsSecureString
if ((Plain $p1) -ne (Plain $p2)) { Write-Host 'Passwords do not match. Nothing was written.' -ForegroundColor Red; exit 1 }
if ((Plain $p1).Length -lt 12) { Write-Host 'Password is shorter than 12 characters. Nothing was written.' -ForegroundColor Red; exit 1 }
$out = Join-Path $OutDir 'NAS-CodeWorks-Signing-KEY-BACKUP.pfx'
if (Test-Path $out) { Write-Host "Already exists: $out (move or rename it first)." -ForegroundColor Red; exit 1 }
Export-PfxCertificate -Cert $c -FilePath $out -Password $p1 | Out-Null
$check = Get-PfxData -FilePath $out -Password $p1
if ($check.EndEntityCertificates[0].Thumbprint -ne $Thumbprint) { Write-Host 'Verification failed.' -ForegroundColor Red; exit 1 }
Write-Host "Backup written and verified: $out" -ForegroundColor Green
Write-Host 'Move it to a USB drive now and keep it offline. If you lose the password the file cannot be opened.'
