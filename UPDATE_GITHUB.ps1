$ErrorActionPreference = "Stop"

$source = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoUrl = "https://github.com/ferixdi-png/threads.git"
$repoDir = Join-Path $env:TEMP "ferixdi-threads-server-github"
$branch = "server-text-v1"

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Git is not installed. Install Git for Windows, then run this script again."
}

if (-not (Test-Path (Join-Path $repoDir ".git"))) {
    if (Test-Path $repoDir) {
        throw "Target folder exists but is not a Git repository: $repoDir"
    }
    git clone $repoUrl $repoDir
    if ($LASTEXITCODE -ne 0) { throw "Git clone failed. Check GitHub authentication." }
}

Push-Location $repoDir
try {
    git fetch origin
    if ($LASTEXITCODE -ne 0) { throw "Git fetch failed. Check network and GitHub access." }
    $remoteBranch = git ls-remote --heads origin $branch
    if ($LASTEXITCODE -ne 0) { throw "Could not read remote branches" }

    if ([string]::IsNullOrWhiteSpace(($remoteBranch | Out-String).Trim())) {
        git switch -c $branch origin/main
    } else {
        # Do not redirect native Git stderr to $null: PowerShell can turn it into a terminating error.
        # Git uses stderr for normal status messages such as "Already on branch".
        git switch $branch
        if ($LASTEXITCODE -ne 0) {
            git switch -c $branch --track "origin/$branch"
        }
        git pull --ff-only origin $branch
    }

    Copy-Item (Join-Path $source "app.py") (Join-Path $repoDir "app.py") -Force
    foreach ($item in @(
        "server", "desktop_reference", "docker", 
        "Dockerfile.server", "docker-compose.server.yml", 
        "requirements-server.txt", "server.env.example", 
        "README_SERVER.md", ".dockerignore", "UPDATE_GITHUB.ps1"
    )) {
        $from = Join-Path $source $item
        $to = Join-Path $repoDir $item
        if (Test-Path $from) {
            if ((Get-Item $from).PSIsContainer) {
                if (Test-Path $to) {
                    Remove-Item $to -Recurse -Force
                }
                Copy-Item $from $to -Recurse -Force
            } else {
                Copy-Item $from $to -Force
            }
        }
    }

    $ignorePath = Join-Path $repoDir ".gitignore"
    if (Test-Path $ignorePath) {
        $ignoreText = Get-Content $ignorePath -Raw
        if ($ignoreText -notmatch '(?m)^data/$') {
            Add-Content -Path $ignorePath -Value "`ndata/"
        }
    } else {
        Set-Content -Path $ignorePath -Value "data/`n.env`n__pycache__/`n*.py[cod]"
    }

    git add app.py server desktop_reference docker Dockerfile.server docker-compose.server.yml requirements-server.txt server.env.example .gitignore .dockerignore README_SERVER.md UPDATE_GITHUB.ps1
    git status --short
    git diff --cached --quiet
    if ($LASTEXITCODE -ne 0) {
        git commit -m "Add text-only server edition"
        if ($LASTEXITCODE -ne 0) { throw "Git commit failed. Check Git identity and permissions." }
    } else {
        Write-Host "No source changes to commit; pushing current branch state."
    }
    git push -u origin $branch
    if ($LASTEXITCODE -ne 0) { throw "Git push failed. Check GitHub authentication and permissions." }

    Write-Host "PUSH COMPLETE"
    Write-Host "Repository: https://github.com/ferixdi-png/threads"
    Write-Host "Branch: $branch"
} finally {
    Pop-Location
}
