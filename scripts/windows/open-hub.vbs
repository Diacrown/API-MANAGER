' Opens the Diacrown Stock Hub console. If the hub is not running yet it is started first (no black window), then the console opens in its own app-style window.
' This is what the desktop shortcut runs.
Option Explicit
Dim fso, sh, root, port, url, tries
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
sh.CurrentDirectory = root

' First run (components not installed yet) or Node.js missing: use the normal launcher, which explains what to do.
If Not fso.FolderExists(root & "\node_modules") Then
  sh.Run """" & root & "\Start Stock Hub.bat""", 1, False
  WScript.Quit
End If

port = "8787"
If fso.FileExists(root & "\.env") Then
  Dim ts, line, m
  Set ts = fso.OpenTextFile(root & "\.env", 1)
  Do Until ts.AtEndOfStream
    line = Trim(ts.ReadLine)
    If UCase(Left(line, 5)) = "PORT=" Then
      m = Trim(Mid(line, 6))
      If IsNumeric(m) And Len(m) > 0 Then port = m
    End If
  Loop
  ts.Close
End If
url = "http://localhost:" & port & "/admin/"

Function HubIsUp()
  HubIsUp = False
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 1000, 1000, 1000, 1000
  http.Open "GET", "http://127.0.0.1:" & port & "/health", False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then HubIsUp = True
  End If
  On Error GoTo 0
End Function

If Not HubIsUp() Then
  sh.Run "cmd /c node src\cli.js serve", 0, False
  For tries = 1 To 30
    WScript.Sleep 1000
    If HubIsUp() Then Exit For
  Next
  If Not HubIsUp() Then
    MsgBox "The Stock Hub did not start. Double-click ""Start Stock Hub.bat"" in the project folder to see why.", 48, "Diacrown Stock Hub"
    WScript.Quit
  End If
End If

Function BrowserPath(exeName)
  Dim hive, p
  BrowserPath = ""
  On Error Resume Next
  For Each hive In Array("HKCU", "HKLM")
    p = ""
    p = sh.RegRead(hive & "\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" & exeName & "\")
    If p <> "" Then If fso.FileExists(p) Then BrowserPath = p : Exit Function
  Next
  On Error GoTo 0
End Function

Dim b
b = BrowserPath("msedge.exe")
If b = "" Then b = BrowserPath("chrome.exe")
If b <> "" Then
  sh.Run """" & b & """ --app=" & url, 1, False   ' its own window, no address bar, like an app
Else
  sh.Run url, 1, False                              ' default browser
End If
