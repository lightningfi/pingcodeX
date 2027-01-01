<#
.SYNOPSIS
Build the clean offline release zip without local venvs, node_modules or data.
#>
param(
    [string]$Output = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path -Parent $root
# Use a short system-temp path: npm cache entries can exceed the classic 260
# character Windows path limit when nested under the project directory.
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ("tb-rel-" + $PID)
if (-not $Output) { $Output = Join-Path $workspace "traceboard-1.0.0-offline.zip" }

if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

foreach ($file in @("README.md", ".env.example", ".gitignore", ".dockerignore", "Dockerfile", "Dockerfile.offline", "docker-compose.yml", "start-traceboard.bat")) {
    Copy-Item -LiteralPath (Join-Path $root $file) -Destination (Join-Path $stage $file)
}

New-Item -ItemType Directory -Force -Path (Join-Path $stage "backend") | Out-Null
Copy-Item -LiteralPath (Join-Path $root "backend/app") -Destination (Join-Path $stage "backend/app") -Recurse
Copy-Item -LiteralPath (Join-Path $root "backend/tests") -Destination (Join-Path $stage "backend/tests") -Recurse
foreach ($file in @("requirements.txt", "requirements.lock", "requirements-dev.txt", "requirements-dev.lock", "pytest.ini")) {
    Copy-Item -LiteralPath (Join-Path $root "backend/$file") -Destination (Join-Path $stage "backend/$file")
}

New-Item -ItemType Directory -Force -Path (Join-Path $stage "frontend") | Out-Null
foreach ($file in @("package.json", "package-lock.json", "tsconfig.json", "tsconfig.node.json", "vite.config.ts", "index.html")) {
    Copy-Item -LiteralPath (Join-Path $root "frontend/$file") -Destination (Join-Path $stage "frontend/$file")
}
foreach ($dir in @("src", "public", "dist")) {
    Copy-Item -LiteralPath (Join-Path $root "frontend/$dir") -Destination (Join-Path $stage "frontend/$dir") -Recurse
}

foreach ($dir in @("vendor", "scripts", "deploy", "docs", "tests")) {
    Copy-Item -LiteralPath (Join-Path $root $dir) -Destination (Join-Path $stage $dir) -Recurse
}
# The unpacked npm cache has very long hash paths that PowerShell 5's
# Expand-Archive cannot extract on Windows. Ship the same cache as a tar.gz
# (extract with `tar -xzf vendor/npm-cache.tar.gz -C vendor` when needed).
$stagedNpmCache = Join-Path $stage "vendor/npm-cache"
if (Test-Path $stagedNpmCache) { Remove-Item -LiteralPath $stagedNpmCache -Recurse -Force }
if (-not (Test-Path (Join-Path $root "vendor/npm-cache.tar.gz"))) {
    Write-Warning "vendor/npm-cache.tar.gz is missing; the release zip will not include the npm rebuild cache."
}

New-Item -ItemType Directory -Force -Path (Join-Path $stage "qa") | Out-Null
foreach ($file in @("e2e-report.json", "traceboard-export-sample.csv", "real_env_projects.json", "real_env_items.json", "real_team.json", "real-board-q1.csv", "release-smoke.png", "release-smoke-team.png", "release-smoke-sprint.png", "release_smoke.mjs", "seed_real_env.py", "configure_real_workspace.py", "run_real_ui_check.py", "real_cache_ui_check.py", "real_ui_check.mjs")) {
    $sourceFile = Join-Path $root "qa/$file"
    if (Test-Path $sourceFile) { Copy-Item -LiteralPath $sourceFile -Destination (Join-Path $stage "qa/$file") }
}

# Remove local caches, compiled bytecode and stale temp directories from the stage.
Get-ChildItem -Path $stage -Recurse -Force -Directory |
    Where-Object { $_.Name -in @("__pycache__", ".pytest_cache") -or $_.Name -like ".e2e-*" } |
    Sort-Object { $_.FullName.Length } -Descending |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
Get-ChildItem -Path $stage -Recurse -Force -File -Include "*.pyc", "*.pyo" |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }

if (Test-Path $Output) { Remove-Item -LiteralPath $Output -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $Output -CompressionLevel Optimal
$hash = (Get-FileHash -LiteralPath $Output -Algorithm SHA256).Hash.ToLowerInvariant()
$size = [math]::Round((Get-Item -LiteralPath $Output).Length / 1MB, 2)
Set-Content -LiteralPath ($Output + ".sha256") -Value "$hash  $(Split-Path -Leaf $Output)" -Encoding ascii
Write-Host "Release: $Output ($size MB)"
Write-Host "SHA256:  $hash"
Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
