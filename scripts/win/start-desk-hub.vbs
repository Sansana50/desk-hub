Set fso = CreateObject("Scripting.FileSystemObject")
Set WshShell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(fso.GetParentFolderName(scriptDir))
WshShell.CurrentDirectory = rootDir

' Prefer standard Node installation, then fall back to PATH (nvm/fnm/Scoop/Volta)
nodeBin = ""
pfNode = WshShell.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
If fso.FileExists(pfNode) Then
  nodeBin = pfNode
Else
  On Error Resume Next
  Set execObj = WshShell.Exec("cmd /c where node")
  If Not execObj Is Nothing Then
    firstLine = Trim(execObj.StdOut.ReadLine())
    If firstLine <> "" And fso.FileExists(firstLine) Then nodeBin = firstLine
  End If
  On Error GoTo 0
End If

If nodeBin = "" Then
  dataDir = rootDir & "\data"
  If Not fso.FolderExists(dataDir) Then fso.CreateFolder(dataDir)
  Set logFile = fso.OpenTextFile(dataDir & "\startup.log", 8, True)
  logFile.WriteLine Now & " [ERROR] node.exe not found in ProgramFiles or PATH."
  logFile.Close
  WScript.Quit 1
End If

WshShell.Run """" & nodeBin & """ """ & rootDir & "\server.js""", 0, False
