#!/bin/bash
# Installs a Kozmo Linux package on this system, launches it as an ordinary user on a virtual
# display, checks it, and uninstalls it. Run as root on a throwaway system: a fresh container
# (see run-in-containers.sh) or a CI runner.
#
#   linux.sh <package.deb|.rpm|.pkg.tar.zst> [output folder for the screenshot and logs]
#
# Checks: every library the binary links to resolves; the desktop entry, icons, AppStream file,
# notices and computer/ bootstrap are in place; Chromium's sandbox is set up as the postinst
# decided; the app starts, shows its window with WM_CLASS "kozmo" and creates its database;
# renderers run inside Chromium's seccomp sandbox; it quits on SIGTERM; uninstalling removes
# everything the package installed. Set KOZMO_SMOKE_WAYLAND=1 to also start it on a headless
# Wayland compositor (sway) and check its app_id.
set -u

package=$(realpath "$1")
out=${2:-/tmp/kozmo-smoke}
mkdir -p "$out"
user=kozmo-tester
failures=0
pass() { echo "PASS $*"; }
fail() {
  echo "FAIL $*"
  failures=$((failures + 1))
}
check() {
  local what=$1
  shift
  if "$@" >/dev/null 2>&1; then pass "$what"; else fail "$what"; fi
}

. /etc/os-release
echo "== $PRETTY_NAME ($(uname -m)), package $(basename "$package")"

# --- Test tools and the package ------------------------------------------------------------------

case "$package" in
  *.deb)
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null
    apt-get install -y -qq xvfb xauth x11-utils imagemagick procps util-linux \
      desktop-file-utils appstream sway jq grim >/dev/null 2>&1
    apt-get install -y --no-install-recommends "$package" >"$out/install.log" 2>&1 ||
      { cat "$out/install.log"; fail "install"; exit 1; }
    remove() { apt-get purge -y kozmo; }
    ;;
  *.rpm)
    dnf -q -y install xorg-x11-server-Xvfb xorg-x11-xauth xwininfo xprop ImageMagick procps-ng \
      util-linux desktop-file-utils appstream sway jq grim which >/dev/null 2>&1
    dnf -y install "$package" >"$out/install.log" 2>&1 ||
      { cat "$out/install.log"; fail "install"; exit 1; }
    remove() { dnf -y remove kozmo; }
    ;;
  *.pkg.tar.*)
    pacman -Syu --noconfirm --needed xorg-server-xvfb xorg-xauth xorg-xwininfo xorg-xprop \
      imagemagick procps-ng util-linux desktop-file-utils appstream sway jq grim which >/dev/null 2>&1
    pacman -U --noconfirm "$package" >"$out/install.log" 2>&1 ||
      { cat "$out/install.log"; fail "install"; exit 1; }
    remove() { pacman -R --noconfirm kozmo; }
    ;;
  *)
    echo "Unknown package type: $package"
    exit 2
    ;;
esac
pass "install with the distribution's package manager"

# --- What the package put on disk ----------------------------------------------------------------

app=/opt/Kozmo
missing=$(ldd "$app/kozmo" | grep 'not found')
if [ -z "$missing" ]; then pass "every linked library resolves"; else fail "unresolved libraries: $missing"; fi
check "/usr/bin/kozmo runs the app" test "$(readlink -f /usr/bin/kozmo)" = "$app/kozmo"
check "desktop entry is valid" desktop-file-validate /usr/share/applications/kozmo.desktop
check "desktop entry StartupWMClass=kozmo" grep -qx 'StartupWMClass=kozmo' /usr/share/applications/kozmo.desktop
check "desktop entry Icon=kozmo" grep -qx 'Icon=kozmo' /usr/share/applications/kozmo.desktop
for size in 16 24 32 48 64 128 256 512; do
  test -s "/usr/share/icons/hicolor/${size}x${size}/apps/kozmo.png" || fail "icon ${size}x${size} missing"
done
pass "hicolor icons 16 to 512 px"
if command -v appstreamcli >/dev/null; then
  appstreamcli validate --no-net /usr/share/metainfo/ch.kozmo.desktop.metainfo.xml >"$out/appstream.log" 2>&1 &&
    pass "AppStream metainfo validates" || { cat "$out/appstream.log"; fail "AppStream metainfo"; }
fi
check "computer/ bootstrap shipped" test -s "$app/resources/computer/bootstrap.sh" -a -s "$app/resources/computer/versions.json"
check "third-party notices shipped" grep -q 'zod@' "$app/resources/THIRD-PARTY-NOTICES.txt"
check "no group- or world-writable files" test -z "$(find "$app" /usr/share/applications/kozmo.desktop -perm /022 ! -type l)"
mode=$(stat -c '%a %U' "$app/chrome-sandbox")
echo "INFO chrome-sandbox mode: $mode; AppArmor profile: $(test -f /etc/apparmor.d/kozmo && echo installed || echo none)"

# --- Launch as an ordinary user ------------------------------------------------------------------

id "$user" >/dev/null 2>&1 || useradd -m "$user"
home=$(getent passwd "$user" | cut -d: -f6)
cat >"$home/launch.sh" <<'INNER'
#!/bin/bash
# Runs inside xvfb-run as the test user.
out=$1
kozmo >"$out/app-x11.log" 2>&1 &
pid=$!
win=
for _ in $(seq 1 90); do
  win=$(xwininfo -root -tree 2>/dev/null | awk '/\("kozmo" "kozmo"\)|\("kozmo" "Kozmo"\)/ {print $1; exit}')
  if [ -n "$win" ] && xwininfo -id "$win" | grep -q 'IsViewable'; then break; fi
  win=
  sleep 1
done
if [ -n "$win" ]; then
  echo "PASS window shown: $(xprop -id "$win" WM_CLASS | cut -d= -f2) title$(xprop -id "$win" WM_NAME | cut -d= -f2)"
  if xprop -id "$win" _NET_WM_ICON | grep -q 'not found'; then
    echo "INFO the window sets no _NET_WM_ICON; the desktop entry provides the icon"
  else
    echo "INFO the window sets _NET_WM_ICON"
  fi
else
  echo "FAIL no Kozmo window became visible within 90 s"
fi
sleep 3
import -window root "$out/screenshot-x11.png" 2>/dev/null || true
for _ in $(seq 1 20); do test -s "$HOME/.config/Kozmo/kozmo.db" && break; sleep 1; done
if test -s "$HOME/.config/Kozmo/kozmo.db"; then echo "PASS database created in ~/.config/Kozmo"; else echo "FAIL no database in ~/.config/Kozmo"; fi
renderers=$(pgrep -u "$(id -u)" -f -- '--type=renderer')
if [ -z "$renderers" ]; then
  echo "FAIL no renderer process"
else
  for r in $renderers; do
    seccomp=$(awk '/^Seccomp:/ {print $2}' "/proc/$r/status")
    if [ "$seccomp" = 2 ]; then echo "PASS renderer $r runs in the seccomp sandbox"; else echo "FAIL renderer $r is not sandboxed (Seccomp: $seccomp)"; fi
  done
fi
if pgrep -u "$(id -u)" -f -- '--no-sandbox' >/dev/null; then echo "FAIL a process runs with --no-sandbox"; fi
kill -TERM "$pid"
for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
if kill -0 "$pid" 2>/dev/null; then echo "FAIL still running 20 s after SIGTERM"; kill -KILL "$pid"; else echo "PASS quits on SIGTERM"; fi
INNER
cat >"$home/launch-wayland.sh" <<'INNER'
#!/bin/bash
# Starts a headless Wayland compositor (sway) and Kozmo on it, with no X server at all, the way a
# Wayland login session would (XDG_SESSION_TYPE=wayland).
out=$1
export XDG_RUNTIME_DIR=$(mktemp -d)
# A copy without the file capabilities some distributions give sway, which a container refuses.
cp /usr/bin/sway "$XDG_RUNTIME_DIR/sway"
WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 "$XDG_RUNTIME_DIR/sway" -c /dev/null >"$out/sway.log" 2>&1 &
sway_pid=$!
for _ in $(seq 1 20); do ls "$XDG_RUNTIME_DIR"/sway-ipc.* >/dev/null 2>&1 && break; sleep 0.5; done
export SWAYSOCK=$(ls "$XDG_RUNTIME_DIR"/sway-ipc.*)
export WAYLAND_DISPLAY=$(ls "$XDG_RUNTIME_DIR" | grep -m1 '^wayland-[0-9]*$')
# A session has its screen before apps start: wait for the virtual output.
for _ in $(seq 1 20); do swaymsg -t get_outputs | jq -e '.[] | select(.active)' >/dev/null 2>&1 && break; sleep 0.5; done
sleep 1
unset DISPLAY
XDG_SESSION_TYPE=wayland KOZMO_USER_DATA_DIR="$HOME/wayland-data" kozmo >"$out/app-wayland.log" 2>&1 &
pid=$!
window=
for _ in $(seq 1 60); do
  window=$(swaymsg -t get_tree | jq -c '.. | objects | select(.app_id? == "kozmo") | {app_id, name, shell, visible}')
  [ -n "$window" ] && break
  sleep 1
done
if [ -n "$window" ]; then
  echo "PASS Wayland window: $window"
else
  echo "FAIL no Wayland window with app_id kozmo"
  swaymsg -t get_tree >"$out/sway-tree.json" 2>&1
  ps -u "$(id -u)" -o pid,stat,args >"$out/processes.txt"
fi
if grep -q 'ozone/platform/x11' "$out/app-wayland.log"; then echo "FAIL fell back to X11"; fi
for _ in $(seq 1 20); do test -s "$HOME/wayland-data/kozmo.db" && break; sleep 1; done
if test -s "$HOME/wayland-data/kozmo.db"; then echo "PASS database created under Wayland"; else echo "FAIL no database under Wayland"; fi
command -v grim >/dev/null && grim "$out/screenshot-wayland.png" 2>/dev/null
kill -TERM "$pid"
for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
if kill -0 "$pid" 2>/dev/null; then echo "FAIL still running 20 s after SIGTERM (Wayland)"; kill -KILL "$pid"; fi
kill "$sway_pid" 2>/dev/null
INNER
chmod 755 "$home"/launch*.sh
chmod 777 "$out"
run_as_user() { su - "$user" -s /bin/bash -c "$*"; }

results=$(run_as_user "xvfb-run -a -s '-screen 0 1280x800x24' $home/launch.sh $out" 2>&1)
echo "$results" | grep -E '^(PASS|FAIL|INFO)'
failures=$((failures + $(echo "$results" | grep -c '^FAIL')))
if [ "${KOZMO_SMOKE_WAYLAND:-0}" = 1 ]; then
  results=$(run_as_user "$home/launch-wayland.sh $out" 2>&1)
  echo "$results" | grep -E '^(PASS|FAIL|INFO)'
  failures=$((failures + $(echo "$results" | grep -c '^FAIL')))
fi
grep -iE 'error|fatal' "$out/app-x11.log" | grep -viE 'dbus|bus\.cc|gles2|viz_main|gpu_init|egl|vaapi|libva|gl_surface|angle' | head -5 |
  sed 's/^/INFO app log: /'

# --- Uninstall -----------------------------------------------------------------------------------

remove >"$out/remove.log" 2>&1 || { cat "$out/remove.log"; fail "uninstall"; }
leftovers=$(ls -d /opt/Kozmo /usr/bin/kozmo /usr/share/applications/kozmo.desktop \
  /usr/share/metainfo/ch.kozmo.desktop.metainfo.xml /etc/apparmor.d/kozmo \
  /usr/share/icons/hicolor/*/apps/kozmo.png 2>/dev/null)
if [ -z "$leftovers" ]; then pass "uninstall removes everything it installed"; else fail "left after uninstall: $leftovers"; fi
check "the person's data stays after uninstall" test -s "$home/.config/Kozmo/kozmo.db"

echo "== $PRETTY_NAME: $failures failure(s)"
exit $((failures > 0))
