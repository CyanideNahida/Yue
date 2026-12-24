!include "Win\COM.nsh"

!macro customInstall
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    ${IfNot} ${isNoDesktopShortcut}
      IfFileExists "$newDesktopLink" 0 doneYueIcon
      Push $0
      Push $1
      Push $2
      Push $3
      StrCpy $0 0
      StrCpy $1 0
      ClearErrors
      IfFileExists "$INSTDIR\resources\Yue-${VERSION}.ico" 0 failedYueIcon
      IfFileExists "$appExe" 0 failedYueIcon
      ; Preserve arguments, working directory and AppUserModelID on an existing Yue link.
      !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ".r2"
      StrCmp $2 0 0 failedYueIcon
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1).r2'
      StrCmp $2 0 0 failedYueIcon
      ${IPersistFile::Load} $1 '("$newDesktopLink",0).r2'
      StrCmp $2 0 0 failedYueIcon
      ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,0).r2'
      StrCmp $2 0 0 failedYueIcon
      StrCmp $3 "$appExe" 0 failedYueIcon
      ${IShellLink::SetIconLocation} $0 '("$INSTDIR\resources\Yue-${VERSION}.ico",0).r2'
      StrCmp $2 0 0 failedYueIcon
      ${IPersistFile::Save} $1 '("$newDesktopLink",1).r2'
      IfErrors failedYueIcon
      StrCmp $2 0 0 failedYueIcon
      System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
      Goto releaseYueIcon
      failedYueIcon:
        DetailPrint "Yue: skipped desktop icon refresh (unexpected shortcut target or file error)."
        ClearErrors
      releaseYueIcon:
        !insertmacro ComHlpr_SafeRelease $1
        !insertmacro ComHlpr_SafeRelease $0
        Pop $3
        Pop $2
        Pop $1
        Pop $0
      doneYueIcon:
    ${EndIf}
  !endif
!macroend
