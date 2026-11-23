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

$installDir = Join-Path $env:LOCALAPPDATA "FERIXDI\\NativeHost"
New-Item -ItemType Directory -Path $installDir -Force | Out-Null
$installedHostExe = Join-Path $installDir "Ferixdi.DeviceHost.exe"
Copy-Item -LiteralPath $hostExe -Destination $installedHostExe -Force

$manifestPath = Join-Path $installDir "$hostName.json"
$manifest = [ordered]@{
    name = $hostName
    description = "FERIXDI Threads device identity provider"
    path = [System.IO.Path]::GetFullPath($installedHostExe)
    type = "stdio"
    allowed_origins = @("chrome-extension://$ExtensionId/")
}

$manifestJson = $manifest | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($manifestPath, $manifestJson, [System.Text.UTF8Encoding]::new($false))
$registryPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
New-Item -Path $registryPath -Force | Out-Null
Set-Item -Path $registryPath -Value $manifestPath

Write-Host ""
Write-Host "FERIXDI device host установлен для текущего пользователя Windows." -ForegroundColor Green
Write-Host "Перезапустите Chrome. Повторите установку в каждом профиле не требуется."
Write-Host "Ключ устройства хранится отдельно от профилей Chrome и защищён Windows DPAPI."
