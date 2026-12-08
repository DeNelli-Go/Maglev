#!/usr/bin/env bash
# Builds QuickJS-NG's command-line engine (qjs) for one Android ABI and writes it as <out-dir>/<abi>/libqjs.so.
#
# yt-dlp runs a JavaScript engine to solve YouTube's signature and "n" challenges (yt-dlp 2025.11.12 and later; the
# solver scripts ship inside the zipimport yt-dlp file Maglev runs). Without one, YouTube can drop to fewer formats and
# slower links. Android runs app binaries only from the app's native library folder, and only files named lib*.so are
# unpacked there, so the executable is packaged as libqjs.so in jniLibs (expo.useLegacyPackaging=true unpacks it).
#
# The source is the release tag's tarball, checked against the SHA-256 below before anything is built. Linked with
# 16 KB pages, like libmaglev_core.so (Android 15+ phones with 16 KB pages refuse 4 KB-aligned ELF files).
#
# Usage: scripts/build-quickjs.sh <abi> <out-dir>   (abi: arm64-v8a, armeabi-v7a or x86_64; needs ANDROID_NDK_HOME and cmake)
# Source: https://github.com/quickjs-ng/quickjs (MIT)
# yt-dlp and JavaScript engines: https://github.com/yt-dlp/yt-dlp/wiki/EJS
# NDK and CMake: https://developer.android.com/ndk/guides/cmake
set -euo pipefail

VERSION=0.18.0
SHA256=28bcd89aa3683fd2a946537e5ce3f11cc46b5cbf3383c7561aaef3df5ff9f1dd
URL="https://github.com/quickjs-ng/quickjs/archive/refs/tags/v${VERSION}.tar.gz"

abi="${1:?abi}"
out="${2:?out-dir}"
case "$abi" in arm64-v8a | armeabi-v7a | x86_64) ;; *) echo "Unknown ABI: $abi" >&2; exit 1 ;; esac
ndk="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
[ -n "$ndk" ] && [ -f "$ndk/build/cmake/android.toolchain.cmake" ] || { echo "Set ANDROID_NDK_HOME to an NDK" >&2; exit 1; }
cmake="${CMAKE:-cmake}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

curl -fsSL --retry 3 -o "$work/src.tar.gz" "$URL"
if command -v sha256sum >/dev/null; then got="$(sha256sum "$work/src.tar.gz" | cut -d' ' -f1)"; else got="$(shasum -a 256 "$work/src.tar.gz" | cut -d' ' -f1)"; fi
[ "$got" = "$SHA256" ] || { echo "QuickJS-NG ${VERSION}: SHA-256 is $got, expected $SHA256" >&2; exit 1; }
tar -xzf "$work/src.tar.gz" -C "$work"

# QJS_BUILD_LIBC puts the std and os modules in the engine, as upstream's own Android build does (their ci.yml).
"$cmake" -S "$work/quickjs-${VERSION}" -B "$work/build" \
  -DCMAKE_TOOLCHAIN_FILE="$ndk/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI="$abi" -DANDROID_PLATFORM=android-24 \
  -DCMAKE_BUILD_TYPE=Release -DQJS_BUILD_LIBC=ON \
  -DCMAKE_EXE_LINKER_FLAGS="-Wl,-z,max-page-size=16384" >/dev/null
"$cmake" --build "$work/build" --target qjs_exe --parallel

strip="$(ls "$ndk"/toolchains/llvm/prebuilt/*/bin/llvm-strip | head -n 1)"
mkdir -p "$out/$abi"
"$strip" -o "$out/$abi/libqjs.so" "$work/build/qjs"
chmod 755 "$out/$abi/libqjs.so"
ls -l "$out/$abi/libqjs.so"
