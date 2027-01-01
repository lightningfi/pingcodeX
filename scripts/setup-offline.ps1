<#
.SYNOPSIS
Prepare Traceboard's Windows runtime: locate (or install) 64-bit Python 3.11,
create backend/.venv, and install the locked runtime dependencies.

.DESCRIPTION
If Python 3.11 x64 is missing, the default behaviour downloads the official
Python 3.11.9 installer, verifies its SHA256, and installs it for the current
user. The Traceboard dependencies themselves are installed from the bundled
vendor/wheels-win directory, without network access.

.PARAMETER Python
Optional path to python.exe (or a command name) to use instead of auto-discovery.

.PARAMETER Offline
Never download Python or packages. Python 3.11 x64 and the bundled wheels must
already be available.

.PARAMETER NoAutoInstallPython
Fail instead of downloading Python when it is missing.
#>
[CmdletBinding()]
param(
    [string]$Python = "",
    [switch]$Offline,
    [switch]$NoAutoInstallPython
)

$ErrorActionPreference = "Stop"
try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {
}

$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root "backend"
$venv = Join-Path $backend ".venv"
$venvPython = Join-Path $venv "Scripts\python.exe"
$lockFile = Join-Path $backend "requirements.lock"
$wheelDir = Join-Path $root "vendor\wheels-win"
$markerFile = Join-Path $venv ".traceboard-deps.sha256"
$pythonInstallerUrl = "https://www.python.org/ftp/python/3.11.9/python-3.11.9-amd64.exe"
$pythonInstallerSha256 = "5ee42c4eee1e6b4464bb23722f90b45303f79442df63083f05322f1785f5fdde"

function Test-PythonRuntime {
    param(
        [string]$Exe,
        [string[]]$Prefix = @()
    )
    if (-not $Exe -or -not (Test-Path -LiteralPath $Exe -PathType Leaf)) {
        return $false
    }
    $code = "import sys,struct;sys.stdout.write('%d.%d %d' % (sys.version_info[0], sys.version_info[1], struct.calcsize('P')*8))"
    try {
        $arguments = @($Prefix) + @("-c", $code)
        $output = & $Exe @arguments 2>$null
        if ($LASTEXITCODE -ne 0) {
            return $false
        }
        $line = $output | Select-Object -Last 1
        return ($null -ne $line -and $line.ToString().Trim() -eq "3.11 64")
    } catch {
        return $false
    }
}

function New-PythonInfo {
    param(
        [string]$Exe,
        [string[]]$Prefix = @()
    )
    $label = $Exe
    if ($Prefix.Count -gt 0) {
        $label = "$Exe $($Prefix -join ' ')"
    }
    return [pscustomobject]@{
        Exe = $Exe
        Prefix = @($Prefix)
        Label = $label
    }
}

function Find-ExplicitPython {
    param([string]$Value)

    $candidates = New-Object System.Collections.Generic.List[string]
    if (Test-Path -LiteralPath $Value -PathType Leaf) {
        $candidates.Add((Resolve-Path -LiteralPath $Value).Path)
    } else {
        $command = Get-Command $Value -CommandType Application -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if ($command) {
            $candidates.Add($command.Path)
        }
    }

    foreach ($exe in $candidates) {
        $prefix = @()
        if ([System.IO.Path]::GetFileNameWithoutExtension($exe) -ieq "py") {
            $prefix = @("-3.11")
        }
        if (Test-PythonRuntime -Exe $exe -Prefix $prefix) {
            return New-PythonInfo -Exe $exe -Prefix $prefix
        }
    }

    throw "指定的 Python 不可用：$Value。需要 64 位 Python 3.11；请传入 python.exe 的完整路径，或去掉 -Python 让脚本自动查找/安装。"
}

function Find-InstalledPython {
    $candidates = New-Object System.Collections.Generic.List[object]

    $pyLauncher = Get-Command "py.exe" -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($pyLauncher) {
        $candidates.Add((New-PythonInfo -Exe $pyLauncher.Path -Prefix @("-3.11")))
    }

    foreach ($name in @("python3.11.exe", "python3.11", "python.exe", "python", "python3.exe", "python3")) {
        Get-Command $name -CommandType Application -All -ErrorAction SilentlyContinue |
            ForEach-Object { $candidates.Add((New-PythonInfo -Exe $_.Path)) }
    }

    $installRoots = @()
    if ($env:LOCALAPPDATA) {
        $installRoots += Join-Path $env:LOCALAPPDATA "Programs\Python"
    }
    if ($env:ProgramFiles) {
        $installRoots += Join-Path $env:ProgramFiles "Python"
    }
    if (${env:ProgramFiles(x86)}) {
        $installRoots += Join-Path ${env:ProgramFiles(x86)} "Python"
    }
    $installRoots += "C:\Python311"

    foreach ($installRoot in $installRoots) {
        if (-not (Test-Path -LiteralPath $installRoot -PathType Container)) {
            continue
        }
        $exe = Join-Path $installRoot "python.exe"
        if (Test-Path -LiteralPath $exe -PathType Leaf) {
            $candidates.Add((New-PythonInfo -Exe $exe))
        }
        if ((Get-Item -LiteralPath $installRoot).Name -ieq "Python") {
            Get-ChildItem -LiteralPath $installRoot -Directory -Filter "Python311*" -ErrorAction SilentlyContinue |
                ForEach-Object {
                    $candidateExe = Join-Path $_.FullName "python.exe"
                    if (Test-Path -LiteralPath $candidateExe -PathType Leaf) {
                        $candidates.Add((New-PythonInfo -Exe $candidateExe))
                    }
                }
        }
    }

    foreach ($registryPath in @(
        "HKCU:\Software\Python\PythonCore\3.11\InstallPath",
        "HKLM:\Software\Python\PythonCore\3.11\InstallPath",
        "HKLM:\Software\WOW6432Node\Python\PythonCore\3.11\InstallPath"
    )) {
        $item = Get-Item -LiteralPath $registryPath -ErrorAction SilentlyContinue
        if (-not $item) {
            continue
        }
        $installDir = $item.GetValue("")
        if ($installDir) {
            $exe = Join-Path $installDir "python.exe"
            if (Test-Path -LiteralPath $exe -PathType Leaf) {
                $candidates.Add((New-PythonInfo -Exe $exe))
            }
        }
    }

    $seen = @{}
    foreach ($candidate in $candidates) {
        $key = ($candidate.Exe + "|" + ($candidate.Prefix -join " ")).ToLowerInvariant()
        if ($seen.ContainsKey($key)) {
            continue
        }
        $seen[$key] = $true
        if (Test-PythonRuntime -Exe $candidate.Exe -Prefix $candidate.Prefix) {
            return $candidate
        }
    }
    return $null
}

function Install-Python311 {
    if ($Offline) {
        throw "未找到 64 位 Python 3.11，且当前使用了 -Offline。请先安装 Python 3.11（https://www.python.org/downloads/release/python-3119/），或去掉 -Offline 让脚本自动安装。"
    }
    if ($NoAutoInstallPython) {
        throw "未找到 64 位 Python 3.11。请先安装 Python 3.11，或去掉 -NoAutoInstallPython 让脚本自动安装。"
    }

    Write-Host "[Traceboard] 未找到可用的 64 位 Python 3.11。" -ForegroundColor Yellow
    Write-Host "[Traceboard] 首次安装需要联网下载官方 Python 3.11.9（约 26 MB）..."
    $installer = Join-Path ([System.IO.Path]::GetTempPath()) ("traceboard-python-3.11.9-" + [guid]::NewGuid().ToString("N") + ".exe")
    $previousProgress = $ProgressPreference
    $ProgressPreference = "SilentlyContinue"
    try {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        } catch {
        }
        try {
            Invoke-WebRequest -Uri $pythonInstallerUrl -OutFile $installer -UseBasicParsing
        } catch {
            throw "下载失败（$($_.Exception.Message)）"
        }
        if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) {
            throw "下载失败，安装包不存在"
        }
        $actualHash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $pythonInstallerSha256) {
            throw "下载的安装包 SHA256 校验失败"
        }

        Write-Host "[Traceboard] 正在为当前用户静默安装 Python 3.11（不需要管理员权限）..."
        $installArgs = @(
            "/quiet",
            "InstallAllUsers=0",
            "PrependPath=0",
            "Include_pip=1",
            "Include_launcher=0",
            "Include_test=0",
            "Include_doc=0",
            "Include_tcltk=0",
            "Include_tools=0",
            "Shortcuts=0",
            "AssociateFiles=0"
        )
        $process = Start-Process -FilePath $installer -ArgumentList $installArgs -Wait -PassThru
        if ($process.ExitCode -ne 0) {
            throw "Python 安装程序退出码 $($process.ExitCode)"
        }
    } catch {
        throw "自动安装 Python 3.11 失败：$($_.Exception.Message)。请手动安装 Python 3.11 后重试，或用 -Python 指定 python.exe 的完整路径。"
    } finally {
        $ProgressPreference = $previousProgress
        Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
    }

    $installed = Find-InstalledPython
    if (-not $installed) {
        throw "Python 安装完成，但仍未找到 64 位 Python 3.11。请手动安装后重试，或用 -Python 指定 python.exe 的完整路径。"
    }
    return $installed
}

function Test-QuietCommand {
    param(
        [string]$Exe,
        [string[]]$Arguments
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Exe @Arguments *> $null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    } finally {
        $ErrorActionPreference = $previous
    }
}

if (-not (Test-Path -LiteralPath $lockFile -PathType Leaf)) {
    throw "缺少依赖锁定文件：$lockFile"
}

if ($Python) {
    $pythonInfo = Find-ExplicitPython -Value $Python
} else {
    $pythonInfo = Find-InstalledPython
    if (-not $pythonInfo) {
        $pythonInfo = Install-Python311
    }
}
Write-Host "[Traceboard] 使用 Python：$($pythonInfo.Label)"

$venvUsable = (Test-Path -LiteralPath $venvPython -PathType Leaf) -and
    (Test-PythonRuntime -Exe $venvPython)
if ((Test-Path -LiteralPath $venv) -and -not $venvUsable) {
    Write-Host "[Traceboard] 检测到不可用或不兼容的虚拟环境，正在重建 backend/.venv ..." -ForegroundColor Yellow
    try {
        Remove-Item -LiteralPath $venv -Recurse -Force
    } catch {
        throw "无法删除旧的虚拟环境 backend/.venv：$($_.Exception.Message)。请先停止正在运行的 Traceboard，然后重试。"
    }
}

if (-not $venvUsable) {
    Write-Host "[Traceboard] 创建虚拟环境 backend/.venv ..."
    $createArgs = @($pythonInfo.Prefix) + @("-m", "venv", $venv)
    & $pythonInfo.Exe @createArgs
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
        throw "创建虚拟环境失败。请确认 Python 3.11 安装完整（包含 venv 模块），然后重试。"
    }
    if (-not (Test-PythonRuntime -Exe $venvPython)) {
        throw "新创建的虚拟环境不是可用的 64 位 Python 3.11：$venvPython"
    }
}

$lockHash = (Get-FileHash -LiteralPath $lockFile -Algorithm SHA256).Hash.ToLowerInvariant()
$dependenciesReady = $false
if (Test-Path -LiteralPath $markerFile -PathType Leaf) {
    $installedHash = (Get-Content -LiteralPath $markerFile -Raw -ErrorAction SilentlyContinue)
    if ($installedHash -and $installedHash.Trim() -eq $lockHash) {
        $dependenciesReady = (Test-QuietCommand -Exe $venvPython -Arguments @("-m", "pip", "check"))
        if ($dependenciesReady) {
            $importCode = "import fastapi, uvicorn, httpx, pydantic, cryptography, tzdata"
            $dependenciesReady = (Test-QuietCommand -Exe $venvPython -Arguments @("-c", $importCode))
        }
    }
}

if ($dependenciesReady) {
    Write-Host "[Traceboard] 后端依赖已就绪，跳过重复安装。"
} else {
    if (Test-Path -LiteralPath $wheelDir -PathType Container) {
        Write-Host "[Traceboard] 正在从 vendor/wheels-win 离线安装后端依赖 ..."
        & $venvPython -m pip install --disable-pip-version-check --no-index `
            --find-links $wheelDir -r $lockFile
        if ($LASTEXITCODE -ne 0) {
            throw "离线依赖安装失败。请确认 vendor/wheels-win 完整，且 Python 为 64 位 3.11。"
        }
    } elseif ($Offline) {
        throw "缺少离线 wheel 目录 vendor/wheels-win，无法在 -Offline 模式下安装依赖。"
    } else {
        Write-Host "[Traceboard] 未找到 vendor/wheels-win，尝试联网安装锁定依赖 ..." -ForegroundColor Yellow
        & $venvPython -m pip install --disable-pip-version-check -r $lockFile
        if ($LASTEXITCODE -ne 0) {
            throw "依赖安装失败。请检查网络后重试。"
        }
    }

    Write-Host "[Traceboard] 正在检查依赖一致性 ..."
    & $venvPython -m pip check
    if ($LASTEXITCODE -ne 0) {
        throw "pip check 失败：后端依赖不完整或不一致。"
    }
    $importCode = "import fastapi, uvicorn, httpx, pydantic, cryptography, tzdata"
    & $venvPython -c $importCode
    if ($LASTEXITCODE -ne 0) {
        throw "后端依赖导入检查失败。请删除 backend/.venv 后重试。"
    }
    Set-Content -LiteralPath $markerFile -Value $lockHash -Encoding Ascii -Force
    Write-Host "[Traceboard] 后端依赖安装完成。" -ForegroundColor Green
}

Write-Host ""
Write-Host "[Traceboard] 运行环境已就绪。" -ForegroundColor Green
Write-Host "[Traceboard] 手动启动：powershell -ExecutionPolicy Bypass -File scripts\run.ps1"
