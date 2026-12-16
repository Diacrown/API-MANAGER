@echo off
rem Double-click to start the Diacrown Stock Hub and open it in your browser.
cd /d "%~dp0"
title Diacrown Stock Hub
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. It is free and needed once.
  echo Opening the download page - install the "LTS" version, then double-click this file again.
  start https://nodejs.org/en/download
  pause
  exit /b 1
)
if not exist node_modules (
  echo First run: installing components, this takes a minute...
  call npm install --omit=dev
  if errorlevel 1 ( echo Install failed - check your internet connection. & pause & exit /b 1 )
)
node src\cli.js serve --open
echo.
if errorlevel 1 (echo The Stock Hub could not start - see the message above.) else (echo You can close this window.)
pause
