@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
    echo.
    echo [LOI] Khong the khoi chay Triem Ngac (ma loi: %EXIT_CODE%).
    pause
    exit /b %EXIT_CODE%
)
exit /b 0
