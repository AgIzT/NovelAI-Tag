@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0.."
call node admin-ui\build.mjs --submissions
if errorlevel 1 goto :failed
call node tools\community_hub_preview.mjs --port 0 --atlas --open --site-fonts
if errorlevel 1 goto :failed
chcp 936 >nul
exit /b 0

:failed
echo 共创预览启动失败，请核对上面的提示。需要 Node.js 22.13 或更新版本。
if /i not "%~1"=="--inner" pause
chcp 936 >nul
exit /b 1
