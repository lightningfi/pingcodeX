<#
.SYNOPSIS
Run Traceboard in the foreground on Windows using the local offline venv.
#>
param(
    [int]$Port = 18080,
    [string]$BindHost = "0.0.0.0"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pythonExe = Join-Path $root "backend/.venv/Scripts/python.exe"
if (-not (Test-Path $pythonExe)) {
    throw "backend/.venv is missing. Run: powershell -ExecutionPolicy Bypass -File scripts/setup-offline.ps1"
}
if (-not (Test-Path (Join-Path $root "frontend/dist/index.html"))) {
    throw "frontend/dist is missing. Use the prebuilt dist in the release, or run npm ci && npm run build in frontend/."
}

$listeners = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($listeners) {
    $owners = $listeners | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object {
        $process = Get-Process -Id $_ -ErrorAction SilentlyContinue
        if ($process) { "$($process.ProcessName) (PID $_)" } else { "PID $_" }
    }
    throw "Port $Port is already in use by $($owners -join ', '). Use another free port, for example: scripts\run.ps1 -Port 18081"
}

if (-not $env:SCRUM_VIEW_DATA_DIR) { $env:SCRUM_VIEW_DATA_DIR = Join-Path $root "data" }
if (-not $env:SCRUM_VIEW_FRONTEND_DIST) { $env:SCRUM_VIEW_FRONTEND_DIST = Join-Path $root "frontend/dist" }
if (-not $env:APP_SECRET_KEY) {
    Write-Host "WARNING: APP_SECRET_KEY is not set; an auto-generated key will be stored in the data directory."
}

if ($BindHost -in @("0.0.0.0", "::", "[::]", "*")) {
    $lanIps = @()
    try {
        $lanIps = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
            Where-Object {
                $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and
                $_.IPAddressToString -notlike "127.*" -and
                $_.IPAddressToString -notlike "169.254.*"
            } |
            ForEach-Object { $_.IPAddressToString } |
            Select-Object -Unique
    } catch {
    }
    Write-Host "Local:  http://127.0.0.1:$Port/"
    foreach ($ip in $lanIps) {
        Write-Host "LAN:    http://${ip}:$Port/"
    }
}

Push-Location (Join-Path $root "backend")
try {
    & $pythonExe -m uvicorn app.main:app --host $BindHost --port $Port --workers 1
} finally {
    Pop-Location
}
