; Gives folders back to File Explorer before the app's files are removed. Leaving the keys behind
; would stop folders from opening at all. Skipped while updating, because the setting stays on.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DetailPrint "Restoring File Explorer as the default file manager"
    ; The app restores the exact previous values from its own backup.
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --restore-file-manager' $0

    ; Fallback for when the app can't start: remove whatever still points here.
    !insertmacro bubbleReleaseVerb "Directory"
    !insertmacro bubbleReleaseVerb "Drive"
    ReadRegStr $0 HKCU "Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow\command" ""
    ${if} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
      DeleteRegKey HKCU "Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow"
    ${endif}
  ${endif}
!macroend

!macro bubbleReleaseVerb CLASS
  ReadRegStr $0 HKCU "Software\Classes\${CLASS}\shell" ""
  ${if} $0 == "BubbleExplorer"
    DeleteRegValue HKCU "Software\Classes\${CLASS}\shell" ""
  ${endif}
  DeleteRegKey HKCU "Software\Classes\${CLASS}\shell\BubbleExplorer"
  ReadRegStr $0 HKCU "Software\Classes\${CLASS}\shell\open\command" ""
  ${if} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
    DeleteRegKey HKCU "Software\Classes\${CLASS}\shell\open"
  ${endif}
!macroend
