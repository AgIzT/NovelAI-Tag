@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0.."
set "HISTORY_PY="

where py >nul 2>nul && set "HISTORY_PY=py"
if not defined HISTORY_PY (
  where python >nul 2>nul && set "HISTORY_PY=python"
)
if not defined HISTORY_PY (
  echo [ERROR] Python 3 is required to open the history launcher.
  pause
  endlocal
  chcp 936 >nul
  exit /b 1
)

%HISTORY_PY% tools\history_launcher.py
set "HISTORY_RESULT=%errorlevel%"
if not "%HISTORY_RESULT%"=="0" pause
endlocal & chcp 936 >nul & exit /b %HISTORY_RESULT%
