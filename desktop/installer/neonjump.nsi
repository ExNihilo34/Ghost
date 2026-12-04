; NeonJump Windows installer (per-user, no admin rights needed).
; Optional: the installer on the Releases page is made by electron-builder instead (npm run build:win).
; Build this one from the desktop folder with:  npm run build:win:nsis   (needs NSIS)
; or by hand, after "npx electron-builder --win dir":  cd installer && makensis neonjump.nsi
Unicode true
!include "MUI2.nsh"

!ifndef VERSION
  ; Read the version from package.json, so it always matches the app.
  !searchparse /file "..\package.json" `"version": "` VERSION `"`
!endif
!ifndef APPDIR
  !define APPDIR "..\dist\win-unpacked"
!endif

Name "NeonJump ${VERSION}"
OutFile "..\dist\NeonJump-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\NeonJump"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "NeonJump ${VERSION}"

!define MUI_ICON "..\build\icon.ico"
!define MUI_UNICON "..\build\icon.ico"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "NeonJump"
VIAddVersionKey "FileDescription" "NeonJump ${VERSION} installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "NeonJump"

Section "NeonJump" SecMain
  ; Close a running copy so its files can be replaced.
  nsExec::Exec 'taskkill /IM NeonJump.exe /F'
  Sleep 800
  SetOutPath "$INSTDIR"
  File /r "${APPDIR}\*.*"
  File "..\build\icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall NeonJump.exe"

  ; Desktop and Start menu shortcuts, with the NeonJump icon.
  CreateShortCut "$DESKTOP\NeonJump.lnk" "$INSTDIR\NeonJump.exe" "" "$INSTDIR\icon.ico" 0
  CreateDirectory "$SMPROGRAMS\NeonJump"
  CreateShortCut "$SMPROGRAMS\NeonJump\NeonJump.lnk" "$INSTDIR\NeonJump.exe" "" "$INSTDIR\icon.ico" 0
  CreateShortCut "$SMPROGRAMS\NeonJump\Uninstall NeonJump.lnk" "$INSTDIR\Uninstall NeonJump.exe" "" "$INSTDIR\icon.ico" 0

  ; Show in Settings > Apps.
  !define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\NeonJump"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "NeonJump"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "NeonJump"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall NeonJump.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  ; Start NeonJump straight away, so an update done from a remote session reconnects by itself.
  Exec '"$INSTDIR\NeonJump.exe"'
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /IM NeonJump.exe /F'
  Sleep 800
  Delete "$DESKTOP\NeonJump.lnk"
  RMDir /r "$SMPROGRAMS\NeonJump"
  ; Stop starting with Windows.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "NeonJump"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.NeonJump"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\NeonJump"
  RMDir /r "$INSTDIR"
SectionEnd
