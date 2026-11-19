#!/bin/bash
# After installing or upgrading the deb, rpm or pacman package. electron-builder fills in the
# executable name and product folder when it builds the package.

APP_DIR='/opt/${sanitizedProductName}'
EXECUTABLE='${executable}'

# The command on PATH.
if type update-alternatives >/dev/null 2>&1; then
  # Replace a plain link left by an older package.
  if [ -L "/usr/bin/$EXECUTABLE" ] && [ "$(readlink "/usr/bin/$EXECUTABLE")" != "/etc/alternatives/$EXECUTABLE" ]; then
    rm -f "/usr/bin/$EXECUTABLE"
  fi
  update-alternatives --install "/usr/bin/$EXECUTABLE" "$EXECUTABLE" "$APP_DIR/$EXECUTABLE" 100 ||
    ln -sf "$APP_DIR/$EXECUTABLE" "/usr/bin/$EXECUTABLE"
else
  ln -sf "$APP_DIR/$EXECUTABLE" "/usr/bin/$EXECUTABLE"
fi

# AppArmor. Ubuntu 23.10 and later only let programs whose profile allows it create user
# namespaces, which Chromium's sandbox uses. The profile below grants that to Kozmo alone and
# confines nothing else. Skipped where AppArmor is off or too old for the profile (Ubuntu 22.04).
apparmor_profile_installed=0
if apparmor_status --enabled >/dev/null 2>&1; then
  profile_source="$APP_DIR/resources/apparmor-profile"
  profile_target="/etc/apparmor.d/$EXECUTABLE"
  if apparmor_parser --skip-kernel-load --debug "$profile_source" >/dev/null 2>&1; then
    cp -f "$profile_source" "$profile_target" && apparmor_profile_installed=1
    # Load it now, except in a chroot (an image being built), where the next boot loads it.
    if ! { [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; }; then
      apparmor_parser --replace --write-cache --skip-read-cache "$profile_target" || true
    fi
  else
    echo "Kozmo: this AppArmor is too old for Kozmo's profile; not installing it."
  fi
fi

# Chromium's sandbox. It prefers user namespaces; where an ordinary user cannot create one (and
# no AppArmor profile allows it), it needs its setuid-root helper instead. The test runs as
# "nobody", because root can always create a user namespace.
userns_for_users() {
  command -v unshare >/dev/null 2>&1 || return 1
  if command -v runuser >/dev/null 2>&1; then
    runuser -u nobody -- unshare --user --map-root-user true >/dev/null 2>&1
  elif command -v setpriv >/dev/null 2>&1; then
    setpriv --reuid=65534 --regid=65534 --clear-groups unshare --user --map-root-user true >/dev/null 2>&1
  else
    return 1
  fi
}
if [ "$apparmor_profile_installed" = 1 ] || userns_for_users; then
  chmod 0755 "$APP_DIR/chrome-sandbox" || true
else
  chmod 4755 "$APP_DIR/chrome-sandbox" || true
fi

if type update-mime-database >/dev/null 2>&1; then
  update-mime-database /usr/share/mime || true
fi
if type update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications || true
fi
if type gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
exit 0
