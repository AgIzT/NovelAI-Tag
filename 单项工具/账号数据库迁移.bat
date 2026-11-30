@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found.
  echo Install Node.js from https://nodejs.org/ then run this again.
  pause
  exit /b 1
)

echo ============================================================
echo  Apply account D1 migrations (migrations-users)
echo  Databases: novelai-tag-users, novelai-tag-users-preview
echo  This does not deploy site code or change Pages bindings.
echo ============================================================
echo.
choice /c YN /n /m "Continue with REMOTE migration? [Y/N] "
if errorlevel 2 exit /b 0

for %%D in (novelai-tag-users-preview novelai-tag-users) do (
  echo.
  echo --- %%D ---
  call npx --yes wrangler@4 d1 migrations apply "%%D" --remote --config wrangler.users.jsonc
  if errorlevel 1 (
    echo.
    echo [ERROR] Remote migration failed for %%D. Check Wrangler login and database name.
    pause
    exit /b 1
  )
)

echo.
echo Remote D1 migrations completed successfully.
pause
