<#
.SYNOPSIS
Windows one-click install and launch for Traceboard.

.DESCRIPTION
Prepares Python 3.11 and the backend virtual environment, starts the service,
and opens the browser after /api/health is ready. Additional arguments are
passed through by start-traceboard.bat.

.PARAMETER Port
Preferred port. Defaults to 18080. If the port was not explicitly supplied and
is busy, the next free port up to 18080 + 20 is used automatically.

.PARAMETER BindHost
Interface to listen on. Defaults to 0.0.0.0 (reachable on the LAN). Pass
127.0.0.1 to restrict access to this machine only.

.PARAMETER Python
Optional path to python.exe (or a command name) to use instead of auto-discovery.

.PARAMETER NoBrowser
Do not open the browser automatically.

.PARAMETER Offline
Never use the network. Python 3.11 x64 must already be installed.

.PARAMETER NoAutoInstallPython
Fail instead of downloading Python 3.11 when it is missing.
#>
[CmdletBinding()]
param(
    [int]$Port = 18080,
    [string]$BindHost = "0.0.0.0",
    [string]$Python = "",
    [switch]$NoBrowser,
    [switch]$Offline,
    [switch]$NoAutoInstallPython
)

$ErrorActionPreference = "Stop"
try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {
}

function Test-PortListening {
    param([int]$Candidate)
    try {
        $listeners = Get-NetTCPConnection -LocalPort $Candidate -State Listen -ErrorAction SilentlyContinue
        return [bool]$listeners
    } catch {
        $listener = $null
        try {
            $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Candidate)
            $listener.Start()
            return $false
        } catch {
            return $true
        } finally {
            if ($listener) {
                $listener.Stop()
            }
        }
    }
}

$root = Split-Path -Parent $PSScriptRoot
$exitCode = 0
try {
    if ($Port -lt 1 -or $Port -gt 65535) {
        throw "端口必须在 1-65535 之间：$Port"
    }
    $frontendIndex = Join-Path $root "frontend\dist\index.html"
    if (-not (Test-Path -LiteralPath $frontendIndex -PathType Leaf)) {
        throw "缺少预构建前端 frontend/dist/index.html。请使用完整发布包，或在 frontend 目录执行 npm ci 与 npm run build。"
    }

    Write-Host "[Traceboard] 正在检查运行环境 ..."
    $setupArgs = @{}
    if ($Python) {
        $setupArgs.Python = $Python
    }
    if ($Offline) {
        $setupArgs.Offline = $true
    }
    if ($NoAutoInstallPython) {
        $setupArgs.NoAutoInstallPython = $true
    }
    & (Join-Path $PSScriptRoot "setup-offline.ps1") @setupArgs

    if (-not $PSBoundParameters.ContainsKey("Port") -and (Test-PortListening -Candidate $Port)) {
        $preferredPort = $Port
        $selected = $false
        for ($candidate = $Port + 1; $candidate -le [Math]::Min(65535, $preferredPort + 20); $candidate++) {
            if (-not (Test-PortListening -Candidate $candidate)) {
                $Port = $candidate
                $selected = $true
                break
            }
        }
        if (-not $selected) {
            throw "端口 $preferredPort 及其后 20 个端口均被占用。请关闭占用端口的程序，或用 -Port 指定其它端口。"
        }
        Write-Host "[Traceboard] 默认端口 $preferredPort 已被占用，自动改用 $Port。" -ForegroundColor Yellow
    }

    $browserHost = $BindHost
    $healthHost = $BindHost
    if ($BindHost -in @("0.0.0.0", "::", "[::]", "*")) {
        $browserHost = "localhost"
        $healthHost = "127.0.0.1"
    }
    if ($browserHost.Contains(":") -and -not $browserHost.StartsWith("[")) {
        $browserHost = "[$browserHost]"
    }
    if ($healthHost.Contains(":") -and -not $healthHost.StartsWith("[")) {
        $healthHost = "[$healthHost]"
    }
    $pageUrl = "http://${browserHost}:$Port/"
    $healthUrl = "http://${healthHost}:$Port/api/health"

    Write-Host ""
    Write-Host "[Traceboard] 服务地址：$pageUrl" -ForegroundColor Cyan
    $lanUrls = @()
    if ($BindHost -in @("0.0.0.0", "::", "[::]", "*")) {
        $lanIps = @()
        try {
            $lanIps = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
                Where-Object {
                    $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and
                    $_.IPAddressToString -notlike "127.*" -and
                    $_.IPAddressToString -notlike "169.254.*"
                } |
                ForEach-Object { $_.IPAddressToString }
        } catch {
        }
        foreach ($ip in ($lanIps | Select-Object -Unique)) {
            $lanUrls += "http://${ip}:$Port/"
        }
    }
    foreach ($url in $lanUrls) {
        Write-Host "[Traceboard] 局域网访问：$url" -ForegroundColor Cyan
    }
    if ($lanUrls.Count -gt 0) {
        Write-Host "[Traceboard] 同一局域网的成员可用局域网地址访问；复制成员链接会自动使用局域网 IP。"
        Write-Host "[Traceboard] 若其他机器打不开，请在管理员 PowerShell 中放行端口："
        Write-Host "            New-NetFirewallRule -DisplayName 'Traceboard $Port' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow"
    }
    Write-Host "[Traceboard] 关闭本窗口或按 Ctrl+C 可停止服务。"

    if (-not $NoBrowser) {
        Write-Host "[Traceboard] 服务就绪后将自动打开默认浏览器。"
        $waitScript = @"
`$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt `$deadline) {
    try {
        `$response = Invoke-WebRequest -Uri '$healthUrl' -UseBasicParsing -TimeoutSec 2
        if (`$response.StatusCode -eq 200) {
            Start-Process '$pageUrl'
            exit 0
        }
    } catch {
    }
    Start-Sleep -Milliseconds 500
}
exit 1
"@
        $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($waitScript))
        Start-Process -FilePath "powershell.exe" `
            -ArgumentList @("-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", $encoded) `
            -WindowStyle Hidden | Out-Null
    }

    & (Join-Path $PSScriptRoot "run.ps1") -Port $Port -BindHost $BindHost
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        $exitCode = $LASTEXITCODE
    }
} catch {
    Write-Host ""
    Write-Host "[Traceboard] 启动失败：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host "[Traceboard] 请根据上面的提示处理后重试，或查看 README.md 的 Windows 启动说明。" -ForegroundColor Yellow
    $exitCode = 1
}
exit $exitCode
