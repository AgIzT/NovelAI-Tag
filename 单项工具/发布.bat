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
  echo Program pushed. Cloudflare Pages will deploy it automatically.
  echo If new data needs this program, verify the live program bytes before using menu 4.
) else if "%RC%"=="3" (
  echo No push requested.
) else (
  echo Publish stopped. Review the message above and check Git before retrying.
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
where git >nul 2>nul
if errorlevel 1 (
  echo Git not found. Please install Git for Windows first.
  exit /b 1
)

call %PY% "tools\publish_program.py" --check-index
if errorlevel 1 exit /b 1

echo == Checking admin UI ==
call node admin-ui\build.mjs
if errorlevel 1 exit /b 1
echo == Checking my submissions UI ==
call node admin-ui\build.mjs --submissions
if errorlevel 1 exit /b 1
echo == Bundling site scripts ==
call node admin-ui\build-site.mjs
if errorlevel 1 exit /b 1
echo == Checking first-load budget ==
call node tools\test_performance_budget.mjs
if errorlevel 1 exit /b 1

call %PY% "tools\publish_program.py"
exit /b %ERRORLEVEL%
