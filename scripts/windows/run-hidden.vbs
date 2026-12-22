' Starts the Stock Hub with no visible window (used by the auto-start task).
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
sh.Run "cmd /c node src\cli.js serve", 0, False
