#Requires -RunAsAdministrator

$ErrorActionPreference = "Stop"
$serviceName = "Cloudflared"

$service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if (-not $service) {
  Write-Host "The Windows Cloudflared service is not installed. No Windows tunnel connector is active as a service."
  exit 0
}

if ($service.Status -ne "Stopped") {
  Stop-Service -Name $serviceName -Force
}
Set-Service -Name $serviceName -StartupType Disabled

$service = Get-Service -Name $serviceName
$processCount = @(Get-Process -Name "cloudflared" -ErrorAction SilentlyContinue).Count
if ($service.Status -ne "Stopped" -or $processCount -ne 0) {
  throw "The Windows Cloudflare Tunnel connector is still active."
}

Write-Host "Windows Cloudflared connector stopped and disabled."
Write-Host "Cloudflare dashboard configuration was not changed. Traffic can now use the intended macOS origin only."
