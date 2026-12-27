<#
.SYNOPSIS
Start the FastAPI dev server and the Vite dev server in two PowerShell windows.
#>
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pythonExe = Join-Path $root "backend/.venv/Scripts/python.exe"
if (-not (Test-Path $pythonExe)) {
    throw "backend/.venv is missing. Run scripts/setup-offline.ps1 first."
}
$backendPort = 18080

Start-Process powershell -WorkingDirectory (Join-Path $root "backend") -ArgumentList @(
    "-NoExit", "-Command", "& '$pythonExe' -m uvicorn app.main:app --reload --host 127.0.0.1 --port $backendPort"
)
Start-Process powershell -WorkingDirectory (Join-Path $root "frontend") -ArgumentList @(
    "-NoExit", "-Command", "`$env:VITE_API_PROXY_TARGET='http://127.0.0.1:$backendPort'; npm run dev"
)
Write-Host "Backend: http://127.0.0.1:$backendPort  |  Frontend: http://127.0.0.1:5173"
