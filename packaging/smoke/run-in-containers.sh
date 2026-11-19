#!/bin/bash
# Installs, launches and uninstalls the Linux packages of this machine's architecture in fresh
# containers of Debian stable, Ubuntu 24.04 and 26.04 LTS, Fedora and (x86-64 only, the only
# architecture of its official image) Arch Linux, with packaging/smoke/linux.sh.
#
#   packaging/smoke/run-in-containers.sh [release folder] [distribution...]
#
# Needs Docker (or KOZMO_SMOKE_ENGINE=podman). Containers are named kozmo-pkg-smoke-<name> and
# removed afterwards; results, logs and screenshots go to <release folder>/smoke/<name>/.
# The containers run without the engine's seccomp and AppArmor profiles, as a desktop session
# does, so that Chromium's sandbox can create user namespaces. KOZMO_SMOKE_WAYLAND=1 adds the
# check on a headless Wayland compositor; it is off by default because the window currently
# often stays hidden on Wayland (ready-to-show never fires; see docs/releasing.md).
set -u
engine=${KOZMO_SMOKE_ENGINE:-docker}
release=$(realpath "${1:-release}")
shift || true
here=$(cd "$(dirname "$0")" && pwd)
case $(uname -m) in
  x86_64) deb_arch=amd64 rpm_arch=x86_64 pacman_arch=x64 all=(debian ubuntu-24.04 ubuntu-26.04 fedora arch) ;;
  aarch64) deb_arch=arm64 rpm_arch=aarch64 pacman_arch=aarch64 all=(debian ubuntu-24.04 ubuntu-26.04 fedora) ;;
  *) echo "Unsupported architecture $(uname -m)" >&2; exit 2 ;;
esac
selected=("${@:-${all[@]}}")

image_of() {
  case $1 in
    debian) echo debian:stable ;;
    ubuntu-24.04) echo ubuntu:24.04 ;;
    ubuntu-26.04) echo ubuntu:26.04 ;;
    fedora) echo fedora:latest ;;
    arch) echo archlinux:latest ;;
  esac
}
package_of() {
  case $1 in
    debian | ubuntu-*) ls "$release"/kozmo_*_"$deb_arch".deb ;;
    fedora) ls "$release"/kozmo-*."$rpm_arch".rpm ;;
    arch) ls "$release"/kozmo-*-"$pacman_arch".pkg.tar.zst ;;
  esac
}

pids=()
for name in "${selected[@]}"; do
  package=$(package_of "$name" 2>/dev/null | head -1)
  if [ -z "$package" ]; then
    echo "No package for $name in $release" >&2
    exit 2
  fi
  out="$release/smoke/$name"
  rm -rf "$out"
  mkdir -p "$out"
  (
    "$engine" run --rm --name "kozmo-pkg-smoke-$name" \
      --security-opt seccomp=unconfined --security-opt apparmor=unconfined --shm-size=1g \
      -e KOZMO_SMOKE_WAYLAND="${KOZMO_SMOKE_WAYLAND:-0}" \
      -v "$package:/pkg/$(basename "$package"):ro" -v "$here:/smoke:ro" -v "$out:/out" \
      "$(image_of "$name")" bash /smoke/linux.sh "/pkg/$(basename "$package")" /out \
      >"$out/result.txt" 2>&1
  ) &
  pids+=($!)
done
status=0
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
for name in "${selected[@]}"; do
  grep -E '^(==|PASS|FAIL|INFO)' "$release/smoke/$name/result.txt"
  echo
done
exit $status
