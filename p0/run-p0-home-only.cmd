@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-p0.ps1" -Mode home-only
echo.
pause
