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
if (Test-Path -LiteralPath $manifestPath) {
    try {
        $previous = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        foreach ($origin in $previous.allowed_origins) {
            if ($origin -match '^chrome-extension://([a-p]{32})/$') {
                $extensionIds += $Matches[1]
            }
        }
    } catch { Write-Warning "Previous host manifest could not be read." }
}
$extensionIds = @($extensionIds | Sort-Object -Unique)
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
Write-Host "FERIXDI installed successfully. Restart Chrome." -ForegroundColor Green
