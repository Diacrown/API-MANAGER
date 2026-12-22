# Puts a "Diacrown Stock Hub" icon on your Desktop and in the Start menu. Double-click create-desktop-shortcut.bat to run this.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$vbs = Join-Path $here 'open-hub.vbs'
$ico = Join-Path $here 'diacrown.ico'
$root = Split-Path (Split-Path $here)
if (-not (Test-Path $vbs)) { throw "Cannot find $vbs" }
$shell = New-Object -ComObject WScript.Shell
$targets = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('Programs')) ''))
foreach ($dir in $targets) {
  if (-not $dir -or -not (Test-Path $dir)) { continue }
  $lnk = $shell.CreateShortcut((Join-Path $dir 'Diacrown Stock Hub.lnk'))
  $lnk.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
  $lnk.Arguments = '"' + $vbs + '"'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = $ico
  $lnk.Description = 'Open the Diacrown Stock Hub (starts it if needed)'
  $lnk.Save()
  Write-Host "Created: $dir\Diacrown Stock Hub.lnk"
}
