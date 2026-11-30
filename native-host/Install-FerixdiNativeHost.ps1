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
    $ExtensionId = "dkadfnhghldopjlkdlgoippbibhnfmog"
}
$extensionIds = @($ExtensionId -split "[,;\s]+" | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
if ($extensionIds.Count -eq 0 -or @($extensionIds | Where-Object { $_ -notmatch "^[a-p]{32}$" }).Count -gt 0) {
    throw "Некорректный ID расширения Chrome. Каждый ID должен содержать 32 символа a-p."
}

$installDir = Join-Path $env:LOCALAPPDATA "FERIXDI\NativeHost"
New-Item -ItemType Directory -Path $installDir -Force | Out-Null
$installedHostExe = Join-Path $installDir "Ferixdi.DeviceHost.exe"
Copy-Item -LiteralPath $hostExe -Destination $installedHostExe -Force

$manifestPath = Join-Path $installDir "$hostName.json"
# Preserve previously registered extension IDs when upgrading.
if (Test-Path -LiteralPath $manifestPath) {
    try {
        $previous = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        $extensionIds = @($extensionIds + @($previous.allowed_origins | ForEach-Object {
            if ($_ -match '^chrome-extension://([a-p]{32})/
    name = $hostName
    description = "FERIXDI Threads device identity provider"
    path = [System.IO.Path]::GetFullPath($installedHostExe)
    type = "stdio"
    allowed_origins = @($extensionIds | ForEach-Object { "chrome-extension://$_/" })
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
) { $Matches[1] }
        }) | Sort-Object -Unique)
    } catch { Write-Warning "Previous host manifest could not be read." }
}
$manifest = [ordered]@{
    name = $hostName
    description = "FERIXDI Threads device identity provider"
    path = [System.IO.Path]::GetFullPath($installedHostExe)
    type = "stdio"
    allowed_origins = @($extensionIds | ForEach-Object { "chrome-extension://$_/" })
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
