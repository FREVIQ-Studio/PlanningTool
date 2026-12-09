; 기획툴 설치기 훅 (0.5.1): 앱에 들어 있는 CLI(bin\pt.exe)를 사용자 PATH에 등록·해제한다.
; bin\ 아래 파일은 scripts/tauri-build.mjs가 bundle.resources로 넣는다(scripts/build-cli-sea.mjs 결과).
; PATH 편집은 pt.exe __path가 한다(레지스트리 원문 유지, 변경 알림). NSIS 문자열 길이 제한을 피하려고 직접 고치지 않는다.

!macro NSIS_HOOK_PREINSTALL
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

!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$INSTDIR\bin\pt.exe" 0 +3
    nsExec::Exec '"$INSTDIR\bin\pt.exe" __path add "$INSTDIR\bin"'
    Pop $0
  ; 아직 실행 중이면 지워지지 않고 다음 업데이트 때 지운다
  Delete "$INSTDIR\bin\pt.exe.old"
  Delete "$INSTDIR\bin\keyring.node.old"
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
