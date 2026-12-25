; Ghost Windows installer (per-user: no admin rights or UAC prompt needed, so it also
; works while you're controlling the PC from another device).
; Built by `npm run build:win` in the desktop folder: tools/build-native.js makes dist/win-unpacked
; from the native/ folder, and tools/build-installer.js runs this script with NSIS.
; It also replaces NeonJump (Ghost's old name): NeonJump is closed and removed, and
; Ghost carries over its PC name and PIN the first time it starts.
Unicode true
ManifestDPIAware true
!include "MUI2.nsh"
!include "LogicLib.nsh"

!ifndef VERSION
  ; Read the version from package.json, unless given with -DVERSION=...
  !searchparse /file "..\package.json" `"version": "` VERSION `"`
!endif
!ifndef APPDIR
  !define APPDIR "..\dist\win-unpacked"
!endif
!define APP "Ghost"
!define EXE "Ghost.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Ghost"
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
; Safety net for quiet updates (see the "Ghost" section): Ghost writes STARTED_FILE when it has
; started; if it doesn't appear, the previous version is put back and FAILED_FILE names the bad one.
!define STARTED_FILE "$APPDATA\Ghost\started-ok"
!define FAILED_FILE "$APPDATA\Ghost\update-failed.txt"
!define PREVIOUS_DIR "$INSTDIR.previous"
!ifndef START_WAIT_ROUNDS
  !define START_WAIT_ROUNDS 45   ; x 2 seconds = 90 seconds for the new Ghost to start
!endif

Name "${APP}"
Caption "${APP} ${VERSION} Setup"
UninstallCaption "Uninstall ${APP}"
!ifndef OUTFILE
  !define OUTFILE "..\dist\Ghost-Setup-${VERSION}.exe"
!endif
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Ghost"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "Ghost ${VERSION}"
ShowInstDetails nevershow
ShowUninstDetails nevershow

; ---------- Look: black and Matrix green ----------
!define MUI_ICON "..\build\icon.ico"
!define MUI_UNICON "..\build\icon.ico"
!define MUI_BGCOLOR "000000"
!define MUI_TEXTCOLOR "C8F7D2"
!define MUI_WELCOMEFINISHPAGE_BITMAP "..\build\installer-welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "..\build\installer-welcome.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "..\build\installer-header.bmp"
!define MUI_HEADERIMAGE_UNBITMAP "..\build\installer-header.bmp"
!define MUI_ABORTWARNING
!define MUI_ABORTWARNING_TEXT "Stop installing Ghost?"

; ---------- Pages ----------
!define MUI_WELCOMEPAGE_TITLE "Install Ghost ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "Ghost lets you see and control this PC from your iPhone, iPad or Mac, at home or away.$\r$\n$\r$\nIf NeonJump (Ghost's old name) is on this PC, it is replaced. Your PC name and PIN are kept.$\r$\n$\r$\nIf you're using this PC from another device right now, the connection drops for a few seconds while Ghost restarts, then picks up again by itself.$\r$\n$\r$\nClick Install to continue."
!define MUI_PAGE_CUSTOMFUNCTION_SHOW WelcomeShow
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Ghost is ready"
!define MUI_FINISHPAGE_TEXT "Ghost is running. Look for the ghost icon by the clock.$\r$\n$\r$\nIf Windows asks whether Ghost may use networks, choose Allow, so your other devices can reach this PC."
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Ghost"
VIAddVersionKey "FileDescription" "Ghost ${VERSION} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "Ghost"
VIAddVersionKey "LegalCopyright" "Ghost"

; The welcome page skips the Next/Install step: its button says Install.
Function WelcomeShow
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:&Install"
FunctionEnd

; No /T: when Ghost updates itself, this installer was started by Ghost, and /T would close it too.
; Every Ghost process has the same name, so /IM alone still closes them all.
; Asks again until nothing is left (Ghost and its window are two programs with one name): what
; still runs would hold on to its files.
!macro CloseApp NAME
  StrCpy $R7 0
  ${Do}
    nsExec::Exec 'taskkill /IM "${NAME}" /F'
    Pop $0
    IntOp $R7 $R7 + 1
    ${If} $0 != "0"
      ${ExitDo}
    ${EndIf}
  ${LoopUntil} $R7 >= 10
!macroend

; Take NeonJump off this PC: it would otherwise start with Windows and hold Ghost's port.
!macro RemoveNeonJump
  !insertmacro CloseApp "NeonJump.exe"
  DeleteRegValue HKCU "${RUN_KEY}" "NeonJump"
  DeleteRegValue HKCU "${RUN_KEY}" "electron.app.NeonJump"
  DeleteRegValue HKCU "${RUN_KEY}" "electron.app.neonjump-desktop"
  DeleteRegValue HKCU "${RUN_KEY}" "com.neonjump.desktop"
  DeleteRegValue HKCU "${APPROVED_KEY}" "NeonJump"
  DeleteRegValue HKCU "${APPROVED_KEY}" "electron.app.NeonJump"
  DeleteRegValue HKCU "${APPROVED_KEY}" "electron.app.neonjump-desktop"
  DeleteRegValue HKCU "${APPROVED_KEY}" "com.neonjump.desktop"
  Delete "$DESKTOP\NeonJump.lnk"
  RMDir /r "$SMPROGRAMS\NeonJump"
  Delete "$SMPROGRAMS\NeonJump.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\NeonJump"
  RMDir /r "$LOCALAPPDATA\Programs\NeonJump"
!macroend

; Moves a folder. Windows can hold on to files of a program that has just been closed for a
; few seconds (antivirus does too), so this keeps trying for about 15 seconds. $R9 is "1" when it worked.
!macro MoveFolder FROM TO
  StrCpy $R9 "0"
  StrCpy $R8 0
  ${Do}
    ClearErrors
    Rename "${FROM}" "${TO}"
    ${IfNot} ${Errors}
      StrCpy $R9 "1"
      ${ExitDo}
    ${EndIf}
    Sleep 500
    IntOp $R8 $R8 + 1
  ${LoopUntil} $R8 >= 30
!macroend

Section "Ghost" SecMain
  SectionIn RO
  ; Close a running copy so its files can be replaced.
  !insertmacro CloseApp "${EXE}"
  !insertmacro RemoveNeonJump
  Sleep 1000

  ; Safety net, part 1. A quiet install (/S) is Ghost updating itself, often with nobody at
  ; the PC. Set the working version aside first, so it can be put back if the new one won't start.
  StrCpy $R0 "0"
  ; Windows refuses to move a folder that a program is "in". Ghost, and so the installer it
  ; starts, is usually in its own folder: step out of it first.
  SetOutPath "$TEMP"
  RMDir /r "${PREVIOUS_DIR}"
  ${If} ${Silent}
  ${AndIf} ${FileExists} "$INSTDIR\${EXE}"
    ReadRegStr $R1 HKCU "${UNINST_KEY}" "DisplayVersion"
    !insertmacro MoveFolder "$INSTDIR" "${PREVIOUS_DIR}"
    StrCpy $R0 $R9
  ${EndIf}

  SetOutPath "$INSTDIR"
  ; Start clean, so no file from an older version is left behind.
  ; (Ghost 1 and 2 were made with Electron: about 300 MB of files that Ghost 3 doesn't use.)
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  Delete "$INSTDIR\*.pak"
  Delete "$INSTDIR\*.dll"
  Delete "$INSTDIR\*.bin"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"
  File /r "${APPDIR}\*.*"
  File "..\build\icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall Ghost.exe"

  ; Shortcuts, with the Ghost icon.
  CreateShortCut "$DESKTOP\Ghost.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\icon.ico" 0 SW_SHOWNORMAL "" "Use this PC from your other devices"
  CreateDirectory "$SMPROGRAMS\Ghost"
  CreateShortCut "$SMPROGRAMS\Ghost\Ghost.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\icon.ico" 0 SW_SHOWNORMAL "" "Use this PC from your other devices"

  ; Listed in Settings > Apps.
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "Ghost"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Ghost"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall Ghost.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall Ghost.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  ; Start Ghost straight away, so an update done from a remote session reconnects by itself.
  ; A quiet install (/S) is Ghost updating itself: start it in the tray, without opening its window.
  Delete "${STARTED_FILE}"
  ${If} ${Silent}
    Exec '"$INSTDIR\${EXE}" --hidden'
  ${Else}
    ; Installed by hand: a version that failed before gets a fresh chance.
    Delete "${FAILED_FILE}"
    Exec '"$INSTDIR\${EXE}"'
  ${EndIf}

  ; Safety net, part 2. Wait for the new Ghost to say it has started. If it doesn't,
  ; put the previous version back and start that, so this PC stays reachable.
  ${If} $R0 == "1"
    StrCpy $R2 0
    ${Do}
      Sleep 2000
      ${If} ${FileExists} "${STARTED_FILE}"
        ${ExitDo}
      ${EndIf}
      IntOp $R2 $R2 + 1
    ${LoopUntil} $R2 >= ${START_WAIT_ROUNDS}
    ${If} ${FileExists} "${STARTED_FILE}"
      RMDir /r "${PREVIOUS_DIR}"
      Delete "${FAILED_FILE}"
    ${Else}
      !insertmacro CloseApp "${EXE}"
      Sleep 1500
      SetOutPath "$TEMP"
      RMDir /r "$INSTDIR"
      !insertmacro MoveFolder "${PREVIOUS_DIR}" "$INSTDIR"
      ${If} $R9 == "0"
        ; Something still holds the folder: copy the working version back instead.
        CopyFiles /SILENT "${PREVIOUS_DIR}\*.*" "$INSTDIR"
      ${EndIf}
      FileOpen $R3 "${FAILED_FILE}" w
      FileWrite $R3 "${VERSION}"
      FileClose $R3
      ${If} $R1 != ""
        WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "$R1"
      ${EndIf}
      Exec '"$INSTDIR\${EXE}" --hidden'
      SetErrorLevel 3
    ${EndIf}
  ${EndIf}
SectionEnd

Section "Uninstall"
  !insertmacro CloseApp "${EXE}"
  Sleep 1000
  Delete "$DESKTOP\Ghost.lnk"
  RMDir /r "$SMPROGRAMS\Ghost"
  ; Stop starting with Windows.
  DeleteRegValue HKCU "${RUN_KEY}" "Ghost"
  DeleteRegValue HKCU "${RUN_KEY}" "electron.app.Ghost"
  DeleteRegValue HKCU "${APPROVED_KEY}" "Ghost"
  DeleteRegValue HKCU "${APPROVED_KEY}" "electron.app.Ghost"
  DeleteRegKey HKCU "${UNINST_KEY}"
  RMDir /r "$INSTDIR"
  RMDir /r "${PREVIOUS_DIR}"
  ; Settings (PC name, PIN) stay in %APPDATA%\Ghost, so a reinstall picks up where you left off.
SectionEnd
