; Settings, caches and temp files live in "$INSTDIR\data" (see electron/main.cjs).
; The stock uninstaller wipes $INSTDIR, which also runs on every upgrade, so
; replace it with one that keeps "data" unless the user asks to remove it.
;
; Keep a single desktop shortcut. Delete known names first, then write
; "Markdown View.lnk" so upgrades overwrite instead of leaving duplicates.

!macro customInstall
  Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
  Delete "$DESKTOP\${PRODUCT_FILENAME}.lnk"
  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 "" "" "${APP_DESCRIPTION}"
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend


!macro customRemoveFiles
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除设置与缓存？$\r$\n（安装目录下的 data 文件夹）" /SD IDNO IDNO mvKeepData
    RMDir /r "$INSTDIR\data"
  ${endIf}
  mvKeepData:

  FindFirst $R0 $R1 "$INSTDIR\*.*"
  mvLoop:
    StrCmp $R1 "" mvDone
    StrCmp $R1 "." mvNext
    StrCmp $R1 ".." mvNext
    StrCmp $R1 "data" mvNext
    IfFileExists "$INSTDIR\$R1\*.*" 0 mvFile
      RMDir /r "$INSTDIR\$R1"
      Goto mvNext
    mvFile:
      Delete "$INSTDIR\$R1"
  mvNext:
    FindNext $R0 $R1
    Goto mvLoop
  mvDone:
  FindClose $R0

  ; Only succeeds when "data" is gone.
  RMDir "$INSTDIR"
!macroend
