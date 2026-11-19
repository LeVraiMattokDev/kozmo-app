#!/bin/bash
# After removing the deb, rpm or pacman package. Not on an upgrade: dpkg then passes "upgrade",
# and rpm runs this after installing the new version, passing the number of versions left (1).
case "$1" in
  upgrade | failed-upgrade | abort-install | abort-upgrade | disappear | 1) exit 0 ;;
esac

APP_DIR='/opt/${sanitizedProductName}'
EXECUTABLE='${executable}'

if type update-alternatives >/dev/null 2>&1; then
  update-alternatives --remove "$EXECUTABLE" "$APP_DIR/$EXECUTABLE" >/dev/null 2>&1 || true
fi
if [ -L "/usr/bin/$EXECUTABLE" ] && [ ! -e "/usr/bin/$EXECUTABLE" ]; then
  rm -f "/usr/bin/$EXECUTABLE"
fi
if [ "$(readlink "/usr/bin/$EXECUTABLE" 2>/dev/null)" = "$APP_DIR/$EXECUTABLE" ]; then
  rm -f "/usr/bin/$EXECUTABLE"
fi

profile="/etc/apparmor.d/$EXECUTABLE"
if [ -f "$profile" ]; then
  if apparmor_status --enabled >/dev/null 2>&1 && ! { [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; }; then
    apparmor_parser --remove "$profile" >/dev/null 2>&1 || true
  fi
  rm -f "$profile"
fi

if type update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications || true
fi
if type gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
exit 0
