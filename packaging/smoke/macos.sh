#!/bin/bash
# Opens the Kozmo dmg, copies the app out, launches it, checks it, and removes it. Run on a
# throwaway Mac such as a CI runner, with a dmg of this Mac's architecture.
#
#   packaging/smoke/macos.sh release/Kozmo-0.1.0-mac-arm64.dmg
set -u
dmg=$1
failures=0
pass() { echo "PASS $*"; }
fail() {
  echo "FAIL $*"
  failures=$((failures + 1))
}

mount=$(mktemp -d)
apps=$(mktemp -d)
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$dmg" >/dev/null || { fail "dmg mounts"; exit 1; }
test -L "$mount/Applications" && pass "dmg offers the Applications shortcut" || fail "no Applications shortcut in the dmg"
cp -R "$mount/Kozmo.app" "$apps/" && pass "app copied out of the dmg" || fail "copy the app"
hdiutil detach "$mount" >/dev/null
app="$apps/Kozmo.app"

plist="$app/Contents/Info.plist"
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")" = ch.kozmo.desktop ] &&
  pass "bundle id ch.kozmo.desktop" || fail "bundle id"
echo "INFO minimum macOS: $(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$plist")"
echo "INFO category: $(/usr/libexec/PlistBuddy -c 'Print :LSApplicationCategoryType' "$plist")"
test -s "$app/Contents/Resources/computer/bootstrap.sh" && pass "computer/ bootstrap shipped" || fail "computer/ missing"
test -s "$app/Contents/Resources/THIRD-PARTY-NOTICES.txt" && pass "third-party notices shipped" || fail "notices missing"
icon=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconFile' "$plist")
test -s "$app/Contents/Resources/${icon%.icns}.icns" && pass "icon in the bundle ($icon)" || fail "icon $icon missing"
codesign --verify --deep --strict "$app" 2>/dev/null && pass "code signature verifies" || fail "code signature"
echo "INFO signature: $(codesign -dv "$app" 2>&1 | grep -E '^(Authority|Signature|TeamIdentifier)' | head -2 | tr '\n' ' ')"
echo "INFO Gatekeeper: $(spctl --assess --type execute "$app" 2>&1 | head -1)"

data="$HOME/Library/Application Support/Kozmo"
"$app/Contents/MacOS/Kozmo" >/tmp/kozmo-smoke.log 2>&1 &
pid=$!
for _ in $(seq 1 60); do test -s "$data/kozmo.db" && break; sleep 1; done
test -s "$data/kozmo.db" && pass "database created in ~/Library/Application Support/Kozmo" || fail "no database"
pgrep -f 'Kozmo Helper \(Renderer\)' >/dev/null && pass "renderer running" || fail "no renderer process"
kill -0 "$pid" 2>/dev/null && pass "still running after start-up" || { fail "exited"; tail -20 /tmp/kozmo-smoke.log; }
kill -TERM "$pid" 2>/dev/null
for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
if kill -0 "$pid" 2>/dev/null; then fail "still running 20 s after SIGTERM"; kill -KILL "$pid"; else pass "quits on SIGTERM"; fi
rm -rf "$apps"

echo "== macOS: $failures failure(s)"
exit $((failures > 0))
