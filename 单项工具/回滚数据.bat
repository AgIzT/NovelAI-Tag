@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0.." || exit /b 1
chcp 65001 >nul
call :run
set "RC=%ERRORLEVEL%"
chcp 936 >nul
if /i "%~1"=="--inner" exit /b %RC%
echo.
if "%RC%"=="0" (
  echo [DONE] Only the selected pointer was switched.
) else if "%RC%"=="3" (
  echo Cancelled. No pointer was changed.
) else (
  echo [ERROR] Rollback stopped. Check both current pointers before retrying.
)
pause
exit /b %RC%

:run
set "PY="
call python --version >nul 2>nul
if not errorlevel 1 set "PY=python"
if not defined PY (
  call py -3 --version >nul 2>nul
  if not errorlevel 1 set "PY=py -3"
)
if not defined PY (
  echo [ERROR] Python not found.
  exit /b 1
)

if not exist r2_config.json (
  echo [ERROR] Missing r2_config.json
  exit /b 1
)
call %PY% "tools\publish_data_r2.py" --rollback-menu
exit /b %ERRORLEVEL%
