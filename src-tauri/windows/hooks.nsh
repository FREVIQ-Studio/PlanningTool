; Folio 설치기 훅 (0.5.1): 앱에 들어 있는 CLI(bin\pt.exe)를 사용자 PATH에 등록·해제한다.
; bin\ 아래 파일은 scripts/tauri-build.mjs가 bundle.resources로 넣는다(scripts/build-cli-sea.mjs 결과).
; PATH 편집은 pt.exe __path가 한다(레지스트리 원문 유지, 변경 알림). NSIS 문자열 길이 제한을 피하려고 직접 고치지 않는다.

; ── 0.5.2 이름 변경(PlanningTool → Folio) 이전 ────────────────────────
; productName이 바뀌면 NSIS의 제거 등록·설치 위치 기억 키·바로 가기 이름이 달라져 예전 설치본이 옆에 남는다.
; 새 설치 전에 예전 설치본을 조용히 제거하고, 같은 폴더(%LOCALAPPDATA%\PlanningTool)에 Folio를 설치한다.
; 폴더를 유지하므로 bin\pt.exe 경로(사용자 PATH, AI 도구의 MCP 등록)가 바뀌지 않는다. 새로 설치하는 PC는 %LOCALAPPDATA%\Folio.
; 자동 실행·바탕 화면 바로 가기는 새 이름으로 옮긴다.
; 로그인 세션(자격 증명 PlanningTool), 웹뷰 데이터·첨부 캐시(%LOCALAPPDATA%\com.planningtool.desktop)는 identifier에 묶여 있어 그대로 남는다.
; 예전 제거기는 /DELETEAPPDATA 없이 실행하므로 앱 데이터를 지우지 않는다.
!define LEGACY_PRODUCT "PlanningTool"
!define LEGACY_DIRKEY "Software\PlanningTool\PlanningTool"
!define LEGACY_UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\PlanningTool"
!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"
Var LegacyDir
Var LegacyUninst
Var LegacyAutostart
Var LegacyDesktop
Var LegacyFound

!macro FOLIO_REMOVE_LEGACY
  StrCpy $LegacyAutostart ""
  StrCpy $LegacyDesktop 0
  StrCpy $LegacyFound 0
  ReadRegStr $LegacyDir HKCU "${LEGACY_DIRKEY}" ""
  ${If} $LegacyDir == ""
    StrCpy $LegacyDir "$LOCALAPPDATA\${LEGACY_PRODUCT}"
  ${EndIf}
  ; 실행 파일 이름(planning-tool.exe)은 Cargo 패키지 이름이라 바뀌지 않는다. 예전 제거 등록이 있는지로 판단한다.
  ReadRegStr $LegacyUninst HKCU "${LEGACY_UNINSTKEY}" "UninstallString"
  ; 새 설치 위치가 예전 폴더와 같아도(Folio 설치 위치 키가 남은 경우) 예전 등록이 있으면 정리한다
  ${If} $LegacyUninst != ""
  ${AndIf} ${FileExists} "$LegacyDir\uninstall.exe"
    StrCpy $LegacyFound 1
    ReadRegStr $LegacyAutostart HKCU "${RUNKEY}" "${LEGACY_PRODUCT}"
    ${If} ${FileExists} "$DESKTOP\${LEGACY_PRODUCT}.lnk"
      StrCpy $LegacyDesktop 1
    ${EndIf}
    ; _?= : 제거기를 임시 폴더로 복사하지 않고 제자리에서 실행해 끝날 때까지 기다린다
    ExecWait '"$LegacyDir\uninstall.exe" /S _?=$LegacyDir'
    Delete "$LegacyDir\uninstall.exe"
    ; 예전 제거기가 남긴 것이 있어도(제거기가 이미 다른 버전으로 바뀐 경우 등) 예전 이름의 등록은 모두 지운다
    DeleteRegKey HKCU "${LEGACY_UNINSTKEY}"
    DeleteRegValue HKCU "${RUNKEY}" "${LEGACY_PRODUCT}"
    Delete "$SMPROGRAMS\${LEGACY_PRODUCT}.lnk"
    Delete "$DESKTOP\${LEGACY_PRODUCT}.lnk"
    DeleteRegKey HKCU "${LEGACY_DIRKEY}"
    DeleteRegKey /ifempty HKCU "Software\${LEGACY_PRODUCT}"
    ; 예전 폴더에 설치한다 (이후 업데이트는 Folio 설치 위치 키로 이 폴더를 찾는다).
    ; 설치기가 먼저 만든 빈 새 폴더는 작업 폴더를 옮긴 뒤에 지운다 (작업 폴더인 동안에는 지워지지 않는다)
    StrCpy $LegacyUninst $INSTDIR
    StrCpy $INSTDIR $LegacyDir
    SetOutPath $INSTDIR
    ${If} $LegacyUninst != $LegacyDir
      RMDir "$LegacyUninst"
    ${EndIf}
  ${EndIf}
!macroend

!macro FOLIO_RESTORE_LEGACY
  ; 예전 설치본에서 Windows 시작 시 자동 실행을 켜 두었으면 새 이름으로 다시 등록한다 (앱의 autostart 플러그인과 같은 형식)
  ${If} $LegacyAutostart != ""
    WriteRegStr HKCU "${RUNKEY}" "${PRODUCTNAME}" '"$INSTDIR\${MAINBINARYNAME}.exe" --autostart'
  ${EndIf}
  ; 앱 안 업데이트(/UPDATE)는 시작 메뉴 바로 가기를 새로 만들지 않는다. 예전 바로 가기는 제거기가 지웠으므로 새 이름으로 만든다.
  ; 이 바로 가기의 AppUserModelID(identifier)가 있어야 Windows 알림이 뜬다.
  ${If} $LegacyFound = 1
  ${AndIfNot} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  ${EndIf}
  ${If} $LegacyDesktop = 1
  ${AndIfNot} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
    CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro FOLIO_REMOVE_LEGACY
  ; 업데이트 중 pt.exe(예: AI 도구가 띄운 pt mcp serve)가 실행 중이면 덮어쓰기가 막힌다.
  ; 실행 중인 파일도 이름은 바꿀 수 있으므로 옆으로 치워 두고 새 파일을 쓴다.
  IfFileExists "$INSTDIR\bin\pt.exe" 0 +4
    Delete "$INSTDIR\bin\pt.exe.old"
    Rename "$INSTDIR\bin\pt.exe" "$INSTDIR\bin\pt.exe.old"
    Nop
  IfFileExists "$INSTDIR\bin\keyring.node" 0 +4
    Delete "$INSTDIR\bin\keyring.node.old"
    Rename "$INSTDIR\bin\keyring.node" "$INSTDIR\bin\keyring.node.old"
    Nop
!macroend

; 설치가 중간에 멈추면(예: 앱 종료 거절) 비켜 둔 파일을 되돌린다
Function .onInstFailed
  IfFileExists "$INSTDIR\bin\pt.exe" pt_done
  IfFileExists "$INSTDIR\bin\pt.exe.old" 0 pt_done
    Rename "$INSTDIR\bin\pt.exe.old" "$INSTDIR\bin\pt.exe"
  pt_done:
  IfFileExists "$INSTDIR\bin\keyring.node" kr_done
  IfFileExists "$INSTDIR\bin\keyring.node.old" 0 kr_done
    Rename "$INSTDIR\bin\keyring.node.old" "$INSTDIR\bin\keyring.node"
  kr_done:
FunctionEnd

; ── 0.5.3 작업 표시줄·바로 가기 아이콘 갱신 ──────────────────────────
; 0.5.2에서 아이콘을 바꿨지만 설치 폴더와 실행 파일 경로(planning-tool.exe)가 그대로라, 탐색기가 경로로 기억한
; 예전 아이콘(셸 아이콘 캐시)을 작업 표시줄·시작 메뉴·바탕 화면에 계속 보였다. 창 아이콘과 exe 리소스는 새 아이콘이었다.
; 설치가 끝나면 바뀐 파일과 바로 가기를 알리고(SHCNE_UPDATEITEM), 아이콘 연결 전체 갱신(SHCNE_ASSOCCHANGED)을 알린다.
; 다시 고정하거나 탐색기를 재시작하지 않아도 다음 실행부터 새 아이콘이 보인다.
!define FOLIO_SHCNE_UPDATEITEM 0x00002000
!define FOLIO_SHCNE_ASSOCCHANGED 0x08000000
; 0x1005 = SHCNF_PATHW | SHCNF_FLUSH, 0x1000 = SHCNF_IDLIST | SHCNF_FLUSH (System 플러그인 인자에는 식을 쓰지 않는다)
!macro FOLIO_NOTIFY_ICON PATH
  IfFileExists "${PATH}" 0 +2
    System::Call 'shell32::SHChangeNotify(i ${FOLIO_SHCNE_UPDATEITEM}, i 0x1005, w "${PATH}", p 0)'
!macroend
!macro FOLIO_REFRESH_ICONS
  !insertmacro FOLIO_NOTIFY_ICON "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro FOLIO_NOTIFY_ICON "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !insertmacro FOLIO_NOTIFY_ICON "$DESKTOP\${PRODUCTNAME}.lnk"
  System::Call 'shell32::SHChangeNotify(i ${FOLIO_SHCNE_ASSOCCHANGED}, i 0x1000, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro FOLIO_RESTORE_LEGACY
  IfFileExists "$INSTDIR\bin\pt.exe" 0 +3
    nsExec::Exec '"$INSTDIR\bin\pt.exe" __path add "$INSTDIR\bin"'
    Pop $0
  ; 아직 실행 중이면 지워지지 않고 다음 업데이트 때 지운다
  Delete "$INSTDIR\bin\pt.exe.old"
  Delete "$INSTDIR\bin\keyring.node.old"
  !insertmacro FOLIO_REFRESH_ICONS
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  IfFileExists "$INSTDIR\bin\pt.exe" 0 +3
    nsExec::Exec '"$INSTDIR\bin\pt.exe" __path remove "$INSTDIR\bin"'
    Pop $0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\bin\pt.exe.old"
  Delete "$INSTDIR\bin\keyring.node.old"
  RMDir "$INSTDIR\bin"
!macroend
