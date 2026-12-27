<#
.SYNOPSIS
Create the Python virtual environment using only bundled Windows wheels.
#>
param(
    [string]$Python = "python"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$venv = Join-Path $root "backend/.venv"
$pythonExe = Join-Path $venv "Scripts/python.exe"

if (-not (Test-Path $pythonExe)) {
    Write-Host "Creating virtual environment at backend/.venv ..."
    & $Python -m venv $venv
    if ($LASTEXITCODE -ne 0) { throw "Could not create the virtual environment. Install Python 3.11 first." }
}

Write-Host "Installing runtime dependencies from vendor/wheels-win (no network required) ..."
& $pythonExe -m pip install --disable-pip-version-check --no-index `
    --find-links (Join-Path $root "vendor/wheels-win") `
    -r (Join-Path $root "backend/requirements.lock")
if ($LASTEXITCODE -ne 0) { throw "Offline dependency installation failed." }

Write-Host "Checking dependency consistency ..."
& $pythonExe -m pip check
if ($LASTEXITCODE -ne 0) { throw "pip check failed." }

Write-Host ""
Write-Host "Runtime environment is ready."
Write-Host "Start the service with:  powershell -ExecutionPolicy Bypass -File scripts/run.ps1"
