@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0.."
node tools\community_hub_preview.mjs --port 0 --atlas --open --site-fonts
set "community_rc=%ERRORLEVEL%"
if not "%community_rc%"=="0" pause
chcp 936 >nul
exit /b %community_rc%
