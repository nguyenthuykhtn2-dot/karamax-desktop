; Karamax Commercial Windows Installer (NSIS 3.x + Modern UI 2 + LZMA Solid)
; Per-user installation by default (%LOCALAPPDATA%\Programs\Karamax — zero UAC friction).
; Preserves user projects (%APPDATA%\KaraStudioAI_Data) & AI models (%LOCALAPPDATA%\KaraStudioAI\models) on uninstall.

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 32

!ifndef APP_VERSION
  !define APP_VERSION "1.3.0"
!endif
!ifndef STAGING_DIR
  !error "STAGING_DIR must be defined via /DSTAGING_DIR=..."
!endif
!ifndef ICON_PATH
  !error "ICON_PATH must be defined via /DICON_PATH=..."
!endif
!ifndef OUT_FILE
  !error "OUT_FILE must be defined via /DOUT_FILE=..."
!endif

!define APP_NAME "Karamax"
!define APP_PUBLISHER "AITUDONGHOA.VN"
!define APP_URL "https://karamax.vn"
!define APP_EXE "Karamax.exe"
!define REG_APP_KEY "Software\Karamax"
!define REG_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Karamax"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${APP_NAME}"
InstallDirRegKey HKCU "${REG_APP_KEY}" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUninstDetails show
BrandingText "Karamax v${APP_VERSION} — Karaoke Video Workstation"

VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey "FileDescription" "Trình cài đặt ${APP_NAME} — Karaoke Video Workstation"
VIAddVersionKey "FileVersion" "${APP_VERSION}.0"
VIAddVersionKey "ProductVersion" "${APP_VERSION}.0"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026 ${APP_PUBLISHER}"

!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!define MUI_ABORTWARNING
!define MUI_ICON "${ICON_PATH}"
!define MUI_UNICON "${ICON_PATH}"
!define MUI_WELCOMEPAGE_TITLE "Chào mừng đến với trình cài đặt ${APP_NAME} ${APP_VERSION}"
!define MUI_WELCOMEPAGE_TEXT "Trình hướng dẫn này sẽ cài đặt ${APP_NAME} — Karaoke Video Workstation lên máy tính của bạn.$\r$\n$\r$\nGói cài đặt siêu nhẹ (~100 MB). Khi mở lần đầu, ${APP_NAME} sẽ hỗ trợ tải 1 lần gói tách nhạc nền Local phù hợp với CPU hoặc GPU NVIDIA RTX của máy.$\r$\n$\r$\nNhấn Tiếp để bắt đầu."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Khởi chạy ${APP_NAME} ngay bây giờ"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Vietnamese"
!insertmacro MUI_LANGUAGE "English"

Var NoShortcuts
Var AutoRelaunch

Function .onInit
  StrCpy $NoShortcuts "0"
  StrCpy $AutoRelaunch "0"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/NO_SHORTCUTS" $R1
  ${IfNot} ${Errors}
    StrCpy $NoShortcuts "1"
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/AUTO_RELAUNCH" $R1
  ${IfNot} ${Errors}
    StrCpy $AutoRelaunch "1"
  ${EndIf}

  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "${APP_NAME} chỉ hỗ trợ Windows 64-bit (x64)."
    Abort
  ${EndIf}

  ${DisableX64FSRedirection}
  IfFileExists "$SYSDIR\vcruntime140_1.dll" vc_ok vc_missing
  vc_missing:
    ${EnableX64FSRedirection}
    ${IfNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONEXCLAMATION \
        "Máy tính hiện thiếu Microsoft Visual C++ 2015-2022 Redistributable (x64) cần thiết để chạy tách nhạc AI.$\r$\n$\r$\nBạn có muốn mở trang tải chính thức từ Microsoft ngay bây giờ không? (Quá trình cài đặt ${APP_NAME} vẫn sẽ tiếp tục.)" \
        IDNO vc_done
      ExecShell "open" "https://aka.ms/vs/17/release/vc_redist.x64.exe"
    ${EndIf}
    Goto vc_done
  vc_ok:
    ${EnableX64FSRedirection}
  vc_done:
FunctionEnd

Section "Karamax Core" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"

  ; Wait cleanly if an existing Karamax.exe is exiting before overwriting files
  ${If} ${FileExists} "$INSTDIR\${APP_EXE}"
    DetailPrint "Đang chờ ${APP_NAME} đóng an toàn trước khi cập nhật..."
    StrCpy $R8 0
    wait_graceful_unlock:
      ClearErrors
      FileOpen $R9 "$INSTDIR\${APP_EXE}" a
      ${If} ${Errors}
        IntOp $R8 $R8 + 1
        ${If} $R8 < 6
          Sleep 400
          Goto wait_graceful_unlock
        ${EndIf}
        ; Fallback for older versions that did not quit automatically
        nsExec::Exec 'taskkill /IM "${APP_EXE}" /F'
        StrCpy $R8 0
        wait_force_unlock:
          ClearErrors
          FileOpen $R9 "$INSTDIR\${APP_EXE}" a
          ${If} ${Errors}
            IntOp $R8 $R8 + 1
            ${If} $R8 < 12
              Sleep 400
              Goto wait_force_unlock
            ${EndIf}
          ${Else}
            FileClose $R9
          ${EndIf}
      ${Else}
        FileClose $R9
      ${EndIf}
    ; Ensure Electron helper processes also release resources\app.asar
    ${If} ${FileExists} "$INSTDIR\resources\app.asar"
      StrCpy $R8 0
      wait_asar_unlock:
        ClearErrors
        FileOpen $R9 "$INSTDIR\resources\app.asar" a
        ${If} ${Errors}
          IntOp $R8 $R8 + 1
          ${If} $R8 < 12
            Sleep 300
            Goto wait_asar_unlock
          ${EndIf}
        ${Else}
          FileClose $R9
        ${EndIf}
    ${EndIf}
  ${EndIf}

  DetailPrint "Đang sao chép tệp ứng dụng ${APP_NAME}..."
  File /r "${STAGING_DIR}\*.*"

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Compute installed footprint in KB for Windows Add/Remove Programs
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0

  WriteRegStr HKCU "${REG_APP_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${REG_APP_KEY}" "Version" "${APP_VERSION}"
  WriteRegStr HKCU "${REG_APP_KEY}" "CreatedShortcuts" "0"

  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "URLInfoAbout" "${APP_URL}"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${REG_UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REG_UNINSTALL_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${REG_UNINSTALL_KEY}" "EstimatedSize" "$0"

  ${If} $NoShortcuts != "1"
    CreateDirectory "$SMPROGRAMS\${APP_NAME}"
    CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
    CreateShortcut "$SMPROGRAMS\${APP_NAME}\Gỡ cài đặt ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\Uninstall.exe" 0
    CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
    WriteRegStr HKCU "${REG_APP_KEY}" "CreatedShortcuts" "1"
  ${EndIf}

  ${If} $AutoRelaunch == "1"
    Sleep 300
    Exec '"$INSTDIR\${APP_EXE}"'
  ${EndIf}
SectionEnd

Section "Uninstall"
  ReadRegStr $R0 HKCU "${REG_APP_KEY}" "CreatedShortcuts"
  ReadRegStr $R1 HKCU "${REG_APP_KEY}" "InstallDir"

  ${If} $R0 == "1"
    ${If} $R1 == "$INSTDIR"
      Delete "$DESKTOP\${APP_NAME}.lnk"
      Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
      Delete "$SMPROGRAMS\${APP_NAME}\Gỡ cài đặt ${APP_NAME}.lnk"
      RMDir "$SMPROGRAMS\${APP_NAME}"
    ${EndIf}
  ${EndIf}

  DetailPrint "Đang gỡ các tệp ứng dụng ${APP_NAME} (giữ nguyên dữ liệu dự án và model AI)..."
  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\resources"
  Delete "$INSTDIR\*.*"
  RMDir /r "$INSTDIR"

  ${If} $R1 == "$INSTDIR"
    DeleteRegKey HKCU "${REG_UNINSTALL_KEY}"
    DeleteRegKey HKCU "${REG_APP_KEY}"
  ${EndIf}
SectionEnd
