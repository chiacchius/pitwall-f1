@echo off
rem Windows: doppio clic per avviare Pit Wall / double-click to start Pit Wall
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found / non trovato: https://nodejs.org ^(LTS^)
  pause
  exit /b 1
)
node start.js %*
pause
