#!/usr/bin/env bash
set -euo pipefail

target="$1"
dir="${2:-txiki.js}"
here="$(cd "$(dirname "$0")" && pwd)"

git init "$dir"
cd "$dir"
git config core.autocrlf false
git fetch --depth 1 "$TXIKI_REPO" "$TXIKI_REF"
git checkout --detach FETCH_HEAD
git submodule update --init --recursive --depth 1 --jobs 4
for patch in "$here"/patches/*.patch; do
  git apply --ignore-whitespace "$patch"
done

flags="-DCMAKE_BUILD_TYPE=Release -DBUILD_WITH_FFI=OFF -DBUILD_WITH_WASM=OFF -DBUILD_WITH_STRIP=ON"
case "$target" in
  linux-*) flags="$flags -DCMAKE_EXE_LINKER_FLAGS=-static" ;;
  macos-*) flags="$flags -DCMAKE_OSX_DEPLOYMENT_TARGET=12.0" ;;
  windows-x64) flags="$flags -A x64" ;;
  windows-arm64) flags="$flags -A ARM64" ;;
esac

cmake -B build $flags
cmake --build build --config Release --parallel 4
