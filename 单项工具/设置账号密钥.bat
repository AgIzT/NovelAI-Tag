@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0.."
set "PYTHONIOENCODING=utf-8"
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install it from https://nodejs.org/ then run this again.
  pause
  exit /b 1
)
py -3 tools\account_secrets.py %*
echo.
pause
