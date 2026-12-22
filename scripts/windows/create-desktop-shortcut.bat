@echo off
rem Creates the "Diacrown Stock Hub" icon on your Desktop and in the Start menu. Run it again if you ever move this folder.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-desktop-shortcut.ps1"
if errorlevel 1 ( echo. & echo Could not create the shortcut. & pause & exit /b 1 )
echo.
echo Done. Look for the blue diamond "Diacrown Stock Hub" on your Desktop. Double-click it any time to open the console.
echo To keep it on the taskbar: right-click the icon, then "Pin to taskbar".
pause
