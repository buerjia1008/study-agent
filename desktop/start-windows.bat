@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js 24 or later.
  pause
  exit /b 1
)
if not exist "node_modules\next\dist\bin\next" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
node "desktop\launcher.mjs" %*
if errorlevel 1 pause
endlocal
