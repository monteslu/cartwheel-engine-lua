#!/usr/bin/env bash
# The engine's asset packer (cwpack) built from the engine's source at the pinned commit, for a system the engine
# release ships no SDK for (an Intel Mac). Writes <out>/bin/cwpack and <out>/deps/fonts (the fonts its "@engine/"
# roots name), the layout tools/pack.mjs reads an engine SDK in.
#
#   scripts/build-cwpack.sh <out dir> [<work dir>]
#
# Needs cmake, ninja, a C and C++ compiler, git and curl. The source is src:cartwheel-engine in scripts/deps.lock
# (checked by SHA-256), its dependencies come from its own scripts/fetch-deps.sh (pinned there), and
# cmake/cwpack/CMakeLists.txt builds cwpack with the engine's own sources and flags. On Linux x64 the result packs
# the same carts, byte for byte, as the SDK's cwpack.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:?usage: scripts/build-cwpack.sh <out dir> [<work dir>]}"
WORK="${2:-$ROOT/build/cwpack-src}"
read -r _ URL VER SHA < <(awk '$1 == "src:cartwheel-engine"' "$ROOT/scripts/deps.lock")
[ -n "${URL:-}" ] || { echo "scripts/deps.lock pins no src:cartwheel-engine" >&2; exit 1; }
sha() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
mkdir -p "$WORK"
SRC="$WORK/engine-$VER"
if [ ! -f "$SRC/.cwl-sha256" ] || [ "$(cat "$SRC/.cwl-sha256")" != "$SHA" ]; then
  curl -fsSL --retry 3 -o "$WORK/engine.tar.gz" "$URL"
  got="$(sha "$WORK/engine.tar.gz")"
  [ "$got" = "$SHA" ] || { echo "$URL: SHA-256 $got, not the pinned $SHA: refused" >&2; exit 1; }
  rm -rf "$SRC"; mkdir -p "$SRC"
  tar -xzf "$WORK/engine.tar.gz" -C "$SRC" --strip-components 1
  rm -f "$WORK/engine.tar.gz"
  echo "$SHA" > "$SRC/.cwl-sha256"
fi
(cd "$SRC" && scripts/fetch-deps.sh --only 'three.c,meshoptimizer,basis_universal,lz4,miniaudio,wasmcart-libs,stb,font:*')
cmake -S "$ROOT/cmake/cwpack" -B "$WORK/build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCW_ENGINE_SRC="$SRC" >/dev/null
cmake --build "$WORK/build" --target cwpack
mkdir -p "$OUT/bin" "$OUT/deps"
exe=cwpack; [ -f "$WORK/build/cwpack.exe" ] && exe=cwpack.exe
cp "$WORK/build/$exe" "$OUT/bin/$exe"
rm -rf "$OUT/deps/fonts"; cp -R "$SRC/deps/fonts" "$OUT/deps/fonts"
rm -f "$OUT/deps/fonts/"*.version
echo "cwpack (engine $VER) -> $OUT/bin/$exe"
