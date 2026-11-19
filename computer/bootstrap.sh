#!/usr/bin/env bash
# Prepares Kozmo's shared tools volume: Node.js, a few static developer tools and every
# agent program with its ACP adapter, pinned by computer/versions.json and the lockfiles in
# computer/agents/<id>/.
#
# It runs inside a short-lived installer container started from the base image named in
# versions.json, with the tools volume mounted read-write at DEST. Bot computers then mount
# the same volume read-only and only need PATH=$DEST/bin:...; nothing is installed per bot.
#
#   bootstrap.sh [--src DIR] [--dest DIR] [--only id,id] [--keep-cache] [--no-prune | --prune-only]
#
# --no-prune keeps versions the manifest no longer names (running bot computers may still use
# them) and leaves $DEST/.prune-pending; --prune-only removes them and does nothing else.
#
# Properties:
# - Idempotent: every component is installed into a directory named after the hash of what
#   defines it (URL + checksum, or package.json + lockfile). If that directory exists the
#   component is done. Nothing else is used as a "done" marker.
# - Resumable: work happens in $DEST/.staging and is moved into place with one rename, so an
#   interruption leaves either nothing or a complete component. Downloads are kept in
#   $DEST/.cache until the run succeeds, so a re-run does not fetch them again.
# - Verified: tarballs and binaries are checked against the SHA-256 in versions.json; npm
#   packages are installed with `npm ci`, which checks every tarball against the lockfile's
#   integrity hash. Install scripts are disabled (--ignore-scripts).
# - Quiet: stdout carries only progress lines of the form
#       KOZMO {"event":"step","id":"node","label":"Node.js 24.22.3","index":1,"total":8,"state":"begin"}
#   and a final {"event":"done",...} or {"event":"error",...}. Everything else goes to
#   $DEST/logs/bootstrap-<time>.log, whose path is reported in every error event.
# - Safe to run twice at once: a lock file serialises concurrent runs.
# - Safe for running bots: $DEST/bin is a symlink switched atomically to a new set of shims, and
#   with --no-prune nothing a running bot may still use is deleted.
set -Eeuo pipefail
umask 022

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST=/opt/kozmo
ONLY=""
KEEP_CACHE=0
PRUNE=1
PRUNE_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-prune) PRUNE=0; shift ;;
    --prune-only) PRUNE_ONLY=1; shift ;;
    --src) SRC="$2"; shift 2 ;;
    --dest) DEST="$2"; shift 2 ;;
    --only) ONLY="$2"; shift 2 ;;
    --keep-cache) KEEP_CACHE=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

MANIFEST="$SRC/versions.json"
mkdir -p "$DEST/logs" "$DEST/.cache/downloads" "$DEST/.cache/npm" "$DEST/.staging" "$DEST/bins"
LOG="$DEST/logs/bootstrap-$(date -u +%Y%m%dT%H%M%SZ).log"
exec 3>&1            # fd 3 = progress channel (original stdout)
exec >>"$LOG" 2>&1   # everything else goes to the log

STEP_ID=""
emit() { printf 'KOZMO %s\n' "$1" >&3; }
json_str() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1"; }
on_error() {
  local code=$?
  emit "{\"event\":\"error\",\"step\":$(json_str "${STEP_ID:-setup}"),\"code\":$code,\"log\":$(json_str "$LOG"),\"tail\":$(json_str "$(tail -n 15 "$LOG" 2>/dev/null)")}"
  exit "$code"
}
trap on_error ERR

# Serialise concurrent runs on the same volume.
exec 9>"$DEST/.lock"
if ! flock -n 9; then
  emit '{"event":"waiting","reason":"another bootstrap is running on this volume"}'
  flock 9
fi

case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) echo "unsupported architecture $(uname -m)"; false ;;
esac

# Small JSON reader over the manifest (python3 ships in the base image).
m() { python3 - "$MANIFEST" "$@" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
for k in sys.argv[2].split('.'):
    d = d[int(k)] if isinstance(d, list) else d[k]
print(json.dumps(d) if isinstance(d, (dict, list)) else d)
PY
}

rm -rf "$DEST/.staging"/* 2>/dev/null || true

# Removes versions the manifest no longer references (agents, Node.js, tools, shim sets).
prune() {
  local cur d v n keep_bin
  for d in "$DEST"/agents/*; do
    [ -d "$d" ] || continue
    cur=$(readlink "$d/current" 2>/dev/null || true)
    for v in "$d"/*; do
      n=$(basename "$v")
      [ -L "$v" ] || [ ! -d "$v" ] || [ "$n" = "$cur" ] || rm -rf -- "$v"
    done
  done
  cur=$(readlink "$DEST/node/current" 2>/dev/null || true)
  for d in "$DEST"/node/*; do
    [ -L "$d" ] || [ "$d" = "$cur" ] || [ "$(basename "$d")" = "$(basename "$cur")" ] || rm -rf -- "$d"
  done
  keep_bin=$(readlink "$DEST/bin" 2>/dev/null || true)
  for d in "$DEST"/bins/*; do
    [ -d "$d" ] || continue
    [ "bins/$(basename "$d")" = "$keep_bin" ] || rm -rf -- "$d"
  done
  for d in "$DEST"/tools/*; do
    [ -d "$d" ] || continue
    grep -rqF "/tools/$(basename "$d")/" "$DEST/$keep_bin" 2>/dev/null || find "$DEST/$keep_bin" -maxdepth 1 -lname "*tools/$(basename "$d")/*" | grep -q . || rm -rf -- "$d"
  done
  rm -f "$DEST/.prune-pending"
}

if [ $PRUNE_ONLY = 1 ]; then
  STEP_ID=prune
  prune
  emit '{"event":"done","pruned":true}'
  exit 0
fi

# Fetches URL into the download cache, verifying SHA-256; prints the cached path.
fetch() {
  local url="$1" sum="$2" out="$DEST/.cache/downloads/$2"
  if [ -f "$out" ] && echo "$sum  $out" | sha256sum -c --status; then echo "$out"; return; fi
  curl -fsSL --retry 4 --retry-delay 2 --connect-timeout 20 -o "$out.part" "$url"
  echo "$sum  $out.part" | sha256sum -c --status || { echo "checksum mismatch for $url"; rm -f "$out.part"; return 1; }
  mv -f "$out.part" "$out"
  echo "$out"
}

AGENT_COUNT=$(m agents | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')
BIN_COUNT=$(m binaries | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')
TOTAL=$((1 + BIN_COUNT + AGENT_COUNT + 1))
INDEX=0
begin() { STEP_ID="$1"; INDEX=$((INDEX + 1)); emit "{\"event\":\"step\",\"id\":\"$1\",\"label\":$(json_str "$2"),\"index\":$INDEX,\"total\":$TOTAL,\"state\":\"begin\"}"; echo "=== $1: $2"; }
end() { emit "{\"event\":\"step\",\"id\":\"$STEP_ID\",\"index\":$INDEX,\"total\":$TOTAL,\"state\":\"$1\"}"; }
wanted() { [ -z "$ONLY" ] || [[ ",$ONLY," == *",$1,"* ]]; }

# --- 1. Node.js ---------------------------------------------------------------
NODE_VERSION=$(m node.version)
NODE_URL=$(m "node.$ARCH.url")
NODE_SUM=$(m "node.$ARCH.sha256")
NODE_DIR="$DEST/node/$NODE_VERSION-$ARCH"
begin node "Node.js $NODE_VERSION"
if [ -x "$NODE_DIR/bin/node" ]; then end skipped; else
  file=$(fetch "$NODE_URL" "$NODE_SUM")
  stage="$DEST/.staging/node"
  mkdir -p "$stage"
  tar -xJf "$file" -C "$stage" --strip-components=1 --no-same-owner
  mkdir -p "$DEST/node"
  mv -T "$stage" "$NODE_DIR"
  end done
fi
export PATH="$NODE_DIR/bin:$PATH"
ln -sfn "$NODE_DIR" "$DEST/node/current"

# --- 2. Static binaries ----------------------------------------------------------
for i in $(seq 0 $((BIN_COUNT - 1))); do
  id=$(m "binaries.$i.id"); ver=$(m "binaries.$i.version"); bin=$(m "binaries.$i.bin")
  url=$(m "binaries.$i.$ARCH.url"); sum=$(m "binaries.$i.$ARCH.sha256")
  member=$(m "binaries.$i.$ARCH" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("member",""))')
  dir="$DEST/tools/$id-$ver-$ARCH"
  begin "$id" "$id $ver"
  if [ -x "$dir/$bin" ]; then end skipped; continue; fi
  file=$(fetch "$url" "$sum")
  stage="$DEST/.staging/$id"
  mkdir -p "$stage"
  if [ -n "$member" ]; then tar -xzf "$file" -C "$stage" --strip-components=1 --no-same-owner "$member"; else cp "$file" "$stage/$bin"; fi
  chmod 0755 "$stage/$bin"
  mkdir -p "$DEST/tools"
  mv -T "$stage" "$dir"
  end done
done

# --- 3. Agents -----------------------------------------------------------------
avx2=0; grep -qw avx2 /proc/cpuinfo 2>/dev/null && avx2=1
for i in $(seq 0 $((AGENT_COUNT - 1))); do
  id=$(m "agents.$i.id"); label=$(m "agents.$i.label")
  begin "agent-$id" "$label"
  if ! wanted "$id"; then end skipped; continue; fi
  src="$SRC/agents/$id"
  # The directory name hashes everything that defines the install: package.json, the lockfile and
  # this agent's manifest entry (bins, links), so any change installs side by side.
  h=$( (cat "$src/package.json" "$src/package-lock.json"; m "agents.$i") | sha256sum | cut -c1-16)
  dir="$DEST/agents/$id/$h"
  if [ -d "$dir/node_modules" ]; then end skipped; else
    stage="$DEST/.staging/agent-$id"
    mkdir -p "$stage"
    cp "$src/package.json" "$src/package-lock.json" "$stage/"
    (cd "$stage" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=warn --cache "$DEST/.cache/npm" --prefer-offline)
    # opencode ships an AVX2 and a "baseline" build for x64; keep only the one this CPU runs.
    if [ "$id" = opencode ] && [ "$ARCH" = x64 ]; then
      if [ $avx2 = 1 ]; then rm -rf "$stage/node_modules/opencode-linux-x64-baseline"
      else rm -rf "$stage/node_modules/opencode-linux-x64" && mv "$stage/node_modules/opencode-linux-x64-baseline" "$stage/node_modules/opencode-linux-x64"; fi
    fi
    # Extra links an agent needs (paths relative to the agent dir -> paths relative to DEST).
    m "agents.$i" | python3 -c 'import json,sys; [print(k, v) for k, v in json.load(sys.stdin).get("links", {}).items()]' | while read -r rel target; do
      rel="${rel//\{arch\}/$ARCH}"
      mkdir -p "$(dirname "$stage/$rel")"
      ln -sfn "$DEST/$target" "$stage/$rel"
    done
    mkdir -p "$DEST/agents/$id"
    mv -T "$stage" "$dir"
    end done
  fi
  ln -sfn "$h" "$DEST/agents/$id/current"
done

# --- 4. Command shims, smoke test, clean-up ---------------------------------------
begin shims "Commands and self-test"
BIN_SET="bins/$(date -u +%Y%m%dT%H%M%SZ)-$$"
newbin="$DEST/$BIN_SET"
rm -rf "$newbin"
mkdir -p "$newbin"
ln -s "$DEST/node/current/bin/node" "$newbin/node"
for t in npm npx; do
  printf '#!/bin/sh\nexec "%s/node/current/bin/node" "%s/node/current/lib/node_modules/npm/bin/%s-cli.js" "$@"\n' "$DEST" "$DEST" "$t" >"$newbin/$t"
done
for i in $(seq 0 $((BIN_COUNT - 1))); do
  id=$(m "binaries.$i.id"); ver=$(m "binaries.$i.version"); bin=$(m "binaries.$i.bin")
  ln -s "$DEST/tools/$id-$ver-$ARCH/$bin" "$newbin/$bin"
done
for i in $(seq 0 $((AGENT_COUNT - 1))); do
  id=$(m "agents.$i.id")
  [ -d "$DEST/agents/$id/current/node_modules" ] || continue
  m "agents.$i.bins" | python3 -c 'import json,sys; [print(k, v) for k, v in json.load(sys.stdin).items()]' | while read -r name target; do
    root="$DEST/agents/$id/current"
    if [[ "$target" == native:* ]]; then
      t="${target#native:}"; t="${t//\{arch\}/$ARCH}"
      printf '#!/bin/sh\nexec "%s/%s" "$@"\n' "$root" "$t" >"$newbin/$name"
    else
      printf '#!/bin/sh\nexec "%s/node/current/bin/node" "%s/%s" "$@"\n' "$DEST" "$root" "$target" >"$newbin/$name"
    fi
  done
done
find "$newbin" -type f -exec chmod 0755 {} +
# Older volumes had a real bin/ folder; the first switch replaces it (not atomically, once).
if [ -d "$DEST/bin" ] && [ ! -L "$DEST/bin" ]; then rm -rf "$DEST/bin"; fi
ln -sfn "$BIN_SET" "$DEST/.bin.next"
mv -T "$DEST/.bin.next" "$DEST/bin"
cp "$MANIFEST" "$DEST/versions.json"
for i in $(seq 0 $((AGENT_COUNT - 1))); do cp "$SRC/agents/$(m "agents.$i.id")/package-lock.json" "$DEST/agents/$(m "agents.$i.id")/current.package-lock.json" 2>/dev/null || true; done

export PATH="$DEST/bin:$PATH" HOME="$DEST/.staging/smoke-home"
mkdir -p "$HOME"
smoke="{"
for c in "node --version" "rg --version" "jq --version"; do v=$($c | head -n1); smoke+="$(json_str "${c%% *}"):$(json_str "$v"),"; done
for i in $(seq 0 $((AGENT_COUNT - 1))); do
  id=$(m "agents.$i.id")
  wanted "$id" || continue
  first=$(m "agents.$i.smoke.0")
  v=$(timeout 60 $first 2>&1 | head -n1)
  smoke+="$(json_str "$id"):$(json_str "$v"),"
done
smoke="${smoke%,}}"
rm -rf "$HOME"

if [ $PRUNE = 1 ]; then prune; else touch "$DEST/.prune-pending"; fi
[ $KEEP_CACHE = 1 ] || rm -rf "$DEST/.cache"
end done
emit "{\"event\":\"done\",\"arch\":\"$ARCH\",\"versions\":$smoke,\"log\":$(json_str "$LOG")}"
