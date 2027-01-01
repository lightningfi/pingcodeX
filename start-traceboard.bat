@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title Traceboard

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\one-click.ps1" %*
set "TRACEBOARD_EXIT=%ERRORLEVEL%"

if not "%TRACEBOARD_EXIT%"=="0" (
    echo.
    echo [Traceboard] Startup failed. See the error message above.
    pause
)
exit /b %TRACEBOARD_EXIT%
