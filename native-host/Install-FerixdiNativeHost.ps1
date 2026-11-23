param(
    [string]$ExtensionId
)

$ErrorActionPreference = "Stop"
$hostName = "com.ferixdi.device"
$hostExe = Join-Path $PSScriptRoot "Ferixdi.DeviceHost.exe"

if (-not (Test-Path -LiteralPath $hostExe -PathType Leaf)) {
    throw "Не найден Ferixdi.DeviceHost.exe. Распакуйте полный архив FERIXDI Threads."
}

if ([string]::IsNullOrWhiteSpace($ExtensionId)) {
    $ExtensionId = Read-Host "Введите ID расширения из chrome://extensions"
}
$ExtensionId = $ExtensionId.Trim().ToLowerInvariant()

if ($ExtensionId -notmatch "^[a-p]{32}$") {
    throw "Некорректный ID расширения Chrome. Откройте chrome://extensions и скопируйте 32 символа ID."
}

$manifestPath = Join-Path $PSScriptRoot "$hostName.json"
$manifest = [ordered]@{
    name = $hostName
    description = "FERIXDI Threads device identity provider"
    path = [System.IO.Path]::GetFullPath($hostExe)
    type = "stdio"
    allowed_origins = @("chrome-extension://$ExtensionId/")
}

$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
$registryPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
New-Item -Path $registryPath -Force | Out-Null
Set-Item -Path $registryPath -Value $manifestPath

Write-Host ""
Write-Host "FERIXDI device host установлен для текущего пользователя Windows." -ForegroundColor Green
Write-Host "Перезапустите Chrome. Повторите установку в каждом профиле не требуется."
Write-Host "Ключ устройства хранится отдельно от профилей Chrome и защищён Windows DPAPI."
