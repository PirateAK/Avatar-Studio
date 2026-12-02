@echo off
rem update-avatar-studio.bat — pulls the latest Avatar Studio from GitHub
setlocal
cd /d "%~dp0"

echo   Updating Avatar Studio from GitHub ...
echo.
git --no-pager -c pull.rebase=false pull --no-rebase --no-edit origin main
if errorlevel 1 (
  echo.
  echo   The update did not finish. Read the message above.
  echo   If it mentions conflicts, close this window and ask for help
  echo   before typing anything else.
  echo.
  pause
  exit /b 1
)

echo.
echo   Update finished.
pause
