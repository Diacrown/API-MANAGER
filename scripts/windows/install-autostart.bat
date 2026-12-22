@echo off
rem Makes the Stock Hub start by itself (hidden) every time you sign in to Windows. No administrator rights needed.
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
> "%STARTUP%\Diacrown Stock Hub.vbs" echo CreateObject("WScript.Shell").Run "wscript.exe ""%~dp0run-hidden.vbs""", 0, False
if errorlevel 1 ( echo Could not write to the Startup folder. & pause & exit /b 1 )
echo Done. The hub will start at your next sign-in. Open http://localhost:8787/admin/
pause
