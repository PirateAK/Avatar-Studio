@echo off
rem start-avatar-studio.bat — starts Avatar Studio (http://127.0.0.1:8788)
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo   Node.js is not installed or not on PATH.
  echo   Install it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

echo   Starting Avatar Studio...
start "" http://127.0.0.1:8788
node server.js
pause
