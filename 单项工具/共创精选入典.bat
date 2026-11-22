@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0.."
where py >nul 2>nul
if errorlevel 1 (
  python -X utf8 tools\import_community_nominations.py --interactive
) else (
  py -3 -X utf8 tools\import_community_nominations.py --interactive
)
set "community_rc=%ERRORLEVEL%"
pause
chcp 936 >nul
exit /b %community_rc%
