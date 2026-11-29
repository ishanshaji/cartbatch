@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 or newer, then run this file again.
  pause
  exit /b 1
)
echo Open http://localhost:4173 in your browser after CartBatch is ready.
echo Keep this window open while you use CartBatch. Press Ctrl+C to stop.
npm.cmd run demo
