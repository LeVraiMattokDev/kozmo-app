; Included by electron-builder's NSIS installer (nsis.include in electron-builder.config.mjs).
;
; The uninstaller removes the app and asks before removing the person's own data: bots,
; conversations, settings and logs in %APPDATA%\Kozmo. It never asks during an update (the old
; version is uninstalled silently with --updated) or a silent uninstall (/S), and keeps the data.

!macro customUnInstall
  ${IfNot} ${isUpdated}
  ${AndIfNot} ${Silent}
    ; Electron keeps data per user, even when the app was installed for all users.
    SetShellVarContext current
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 \
      "Also delete your Kozmo data?$\r$\n$\r$\nThis removes your bots, conversations, settings and saved sign-ins from this computer ($APPDATA\Kozmo). Bots' computers in your container engine are not touched.$\r$\n$\r$\nChoose No to keep them for a later install." \
      /SD IDNO IDNO kozmo_keep_data
      RMDir /r "$APPDATA\Kozmo"
    kozmo_keep_data:
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  ${EndIf}
!macroend
