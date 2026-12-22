@echo off
rem Stops the Stock Hub if it is running in the background (it only closes the hub, nothing else).
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'cli\.js\s+serve' }; if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Write-Host 'Stock Hub stopped.' } else { Write-Host 'The Stock Hub was not running.' }"
pause
