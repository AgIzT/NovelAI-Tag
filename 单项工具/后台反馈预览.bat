@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0.."
call node admin-ui\build.mjs
if errorlevel 1 goto :failed
set "DEMO=--feedback"
if /i "%~1"=="--picks-demo" set "DEMO=--picks-demo"
if /i "%~1"=="--ai-demo" set "DEMO=--ai-demo --feedback --nsfw-zone"
call node tools\community_hub_preview.mjs %DEMO% --port 0 --open
if errorlevel 1 goto :failed
chcp 936 >nul
exit /b 0

:failed
echo 后台预览启动失败，请核对上面的提示。需要 Node.js 22.13 或更新版本。
pause
chcp 936 >nul
exit /b 1
