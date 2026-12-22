@echo off
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Diacrown Stock Hub.vbs"
rem older versions used a scheduled task:
schtasks /Delete /TN "Diacrown Stock Hub" /F >nul 2>&1
echo Autostart removed.
pause
