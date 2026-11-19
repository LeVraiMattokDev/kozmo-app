#!/bin/bash
# Installs, launches and uninstalls the x86-64 Linux packages in fresh containers of Debian
# stable, Ubuntu 24.04 and 26.04 LTS, Fedora and Arch Linux, with packaging/smoke/linux.sh.
#
#   packaging/smoke/run-in-containers.sh [release folder] [distribution...]
#
# Needs Docker (or KOZMO_SMOKE_ENGINE=podman). Containers are named kozmo-pkg-smoke-<name> and
# removed afterwards; results, logs and screenshots go to <release folder>/smoke/<name>/.
# The containers run without the engine's seccomp and AppArmor profiles, as a desktop session
# does, so that Chromium's sandbox can create user namespaces.
set -u
engine=${KOZMO_SMOKE_ENGINE:-docker}
release=$(realpath "${1:-release}")
shift || true
here=$(cd "$(dirname "$0")" && pwd)
all=(debian ubuntu-24.04 ubuntu-26.04 fedora arch)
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
    debian | ubuntu-*) ls "$release"/kozmo_*_amd64.deb ;;
    fedora) ls "$release"/kozmo-*.x86_64.rpm ;;
    arch) ls "$release"/kozmo-*-x64.pkg.tar.zst ;;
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
      -e KOZMO_SMOKE_WAYLAND=1 \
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
