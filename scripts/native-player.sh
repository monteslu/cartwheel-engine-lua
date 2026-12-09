#!/usr/bin/env bash
# The native dev host: wasmcart-native's wasmcart-run with patches/wasmcart-native applied (--debug-file, the
# dev loop's way into a running cart: docs/dev-loop.md). Until wasmcart-native ships the option, build a
# player that has it from a checkout:
#
#   scripts/native-player.sh <wasmcart-native checkout> [out dir]     (default: build/wasmcart-native)
#
# The checkout is not touched: its tracked files are copied to <out dir>, patched and built there. It needs
# what wasmcart-native's own build needs (its README: deps/libnode; for WebGPU carts pass
# CMAKE_ARGS="-DNATIVE_DAWN_DIR=... -DWASMCART_WGPU_JS_DIR=..."). The player is <out dir>/build/wasmcart-run:
#
#   node tools/dev.mjs examples/lanterntrail --host native --player build/wasmcart-native/build/wasmcart-run
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src=${1:?usage: scripts/native-player.sh <wasmcart-native checkout> [out dir]}
out=${2:-$ROOT/build/wasmcart-native}
[ -f "$src/src/main.c" ] || { echo "$src is not a wasmcart-native checkout" >&2; exit 1; }
src="$(cd "$src" && pwd)"
rm -rf "$out/src" && mkdir -p "$out"
git -C "$src" archive HEAD | tar -x -C "$out"
for p in "$ROOT"/patches/wasmcart-native/*.patch; do
  ( cd "$out" && patch -p1 --quiet --forward < "$p" )
done
# shellcheck disable=SC2086
cmake -S "$out" -B "$out/build" -DCMAKE_BUILD_TYPE=Release -DLIBNODE_DIR="${LIBNODE_DIR:-$src/deps/libnode}" ${CMAKE_ARGS:-} >/dev/null
cmake --build "$out/build" -j "${JOBS:-8}" >/dev/null
echo "built $out/build/wasmcart-run"
