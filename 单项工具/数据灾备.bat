@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0.." || exit /b 1
chcp 65001 >nul
set "RC=1"
set "PY="
if defined PYTHON_EXE if exist "%PYTHON_EXE%" set PY="%PYTHON_EXE%"
if not defined PY (
  call python --version >nul 2>nul
  if not errorlevel 1 set "PY=python"
)
if not defined PY (
  call py -3 --version >nul 2>nul
  if not errorlevel 1 set "PY=py -3"
)
if not defined PY (
  echo [ERROR] Python 3 not found.
  goto finish
)
call %PY% -B -X utf8 tools\data_backup.py menu
set "RC=%ERRORLEVEL%"
:finish
if not "%~1"=="--inner" pause
chcp 936 >nul
endlocal & exit /b %RC%
