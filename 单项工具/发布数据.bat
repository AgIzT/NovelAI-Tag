@echo off
setlocal EnableExtensions
cd /d "%~dp0.."

if /i "%~1"=="--inner" goto :inner

echo Publishing data from %CD%
echo.
call "%~f0" --inner
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" (
  echo Done. The R2 data release is active; Git and Pages were not changed.
) else (
  echo Data publish stopped. If pointer verification failed, check the active release before retrying.
)
pause
exit /b %RC%

:inner
chcp 65001 >nul
call :run
set "RC=%ERRORLEVEL%"
chcp 936 >nul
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
  echo Install Python 3 from https://www.python.org/downloads/ ^(tick "Add to PATH"^).
  exit /b 1
)

if not exist r2_config.json (
  echo [ERROR] Missing r2_config.json
  echo Copy r2_config.example.json to r2_config.json and fill in your R2 keys.
  exit /b 1
)

echo == Checking artist style release data ==
call %PY% "tools\build_artist_styles.py" --check
if errorlevel 1 exit /b 1

echo == Checking private takedowns before media sync ==
call %PY% "tools\publish_takedowns.py"
if errorlevel 1 exit /b 1

echo == Syncing images and JSON metadata to Cloudflare R2 ==
call %PY% "tools\sync_r2.py"
set "RC=%ERRORLEVEL%"
if "%RC%"=="0" goto :sync_ok
if "%RC%"=="2" (
  echo [WARN] R2 asset sync reported metadata issues, code %RC%. Continuing.
  goto :sync_ok
)
echo [ERROR] R2 asset sync failed with code %RC%.
exit /b %RC%

:sync_ok
echo == Packing repeated codex notes ==
call %PY% "tools\codex_note_pack.py" --apply
if errorlevel 1 exit /b 1

echo == Building cross-codex update index ==
call %PY% "tools\build_updates_index.py"
if errorlevel 1 exit /b 1

echo == Building share card index ==
call %PY% "tools\build_share_index.py"
if errorlevel 1 exit /b 1

echo == Building tag Chinese glossary shards ==
call %PY% "tools\build_tag_zh.py"
if errorlevel 1 exit /b 1

echo == Building artist sample index ==
call %PY% "tools\build_artist_index.py"
if errorlevel 1 exit /b 1

echo == Building first screen heads for large codexes ==
call node "tools\build_codex_heads.mjs"
if errorlevel 1 echo [WARN] First screen heads were not rebuilt. Outdated ones are left out and pages load the whole codex first.

echo == Publishing immutable JSON release to Cloudflare R2 ==
call %PY% "tools\publish_data_r2.py" --publish
if errorlevel 1 exit /b 1

exit /b 0
