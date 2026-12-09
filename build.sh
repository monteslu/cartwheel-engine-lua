#!/usr/bin/env bash
# Build the carts: Lantern Trail in Lua on the player
# (examples/lanterntrail/build/cart-wgpu/carts/lanterntrail.wasc and
# lanterntrail_auto.wasc) and, for measuring against, the same game in C from
# the pinned starter (deps/cartwheel-starter/build/cart-wgpu/carts/). The
# first run fetches the engine SDK, Lua with the JIT, and the starter.
#   RELEASE=1 ./build.sh    carts as releases ship them (ThinLTO, wasm-opt, the .lua files as bytecode;
#                           CMAKE_ARGS=-DCWL_BYTECODE=OFF packs the source instead)
#   ONLY=lua|c ./build.sh   one of the two
#   NATIVE=1 ./build.sh     the benchmarks as native programs too (examples/bench/build/native)
#   CMAKE_ARGS="-DCWL_JIT_OFF=ON" BUILD=build-nojit ONLY=lua ./build.sh   a variant in its own tree
. "$(dirname "$0")/scripts/lib.sh"
check_tools
host=$(host_target)
native=$(sdk "$host")
cart=$(sdk cart-wgpu)
lua_src >/dev/null
luac=$(luac_wasm) # a release packs bytecode
st=$(starter)
dev=$([ -n "${RELEASE:-}" ] && echo OFF || echo ON)
tree=${BUILD:-build}

# configure_cart <source dir> [cmake args...]: <source dir>/$tree/cart-wgpu
configure_cart() {
  local src=$1; shift
  cmake -S "$src" -B "$src/$tree/cart-wgpu" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -Dcartwheel_DIR="$cart/lib/cmake/cartwheel" -DCMAKE_TOOLCHAIN_FILE="$cart/cmake/cart.cmake" \
    -DCW_CWPACK="$native/bin/cwpack" -DCW_CART_DEV="$dev" -DCWL_LUAC="$luac" "$@" >/dev/null
}

if [ "${ONLY:-lua}" = lua ] || [ -z "${ONLY:-}" ]; then
  game="$ROOT/examples/lanterntrail"
  # shellcheck disable=SC2086
  configure_cart "$game" ${CMAKE_ARGS:-}
  ninja -C "$game/$tree/cart-wgpu"
  echo "built examples/lanterntrail/$tree/cart-wgpu/carts/lanterntrail.wasc (Lua)"
  # the binding benchmarks: the same loops in Lua and in C
  # shellcheck disable=SC2086
  configure_cart "$ROOT/examples/bench" ${CMAKE_ARGS:-}
  ninja -C "$ROOT/examples/bench/$tree/cart-wgpu"
  echo "built examples/bench/$tree/cart-wgpu/carts/luabench.wasc and cbench.wasc"
  if [ -n "${NATIVE:-}" ]; then # the benchmarks natively too: the player with plain PUC Lua (no JIT outside a cart)
    cmake -S "$ROOT/examples/bench" -B "$ROOT/examples/bench/$tree/native" -G Ninja -DCMAKE_BUILD_TYPE=Release \
      -Dcartwheel_DIR="$native/lib/cmake/cartwheel" >/dev/null
    ninja -C "$ROOT/examples/bench/$tree/native"
    echo "built examples/bench/$tree/native/luabench_self"
  fi
fi
if [ "${ONLY:-c}" = c ] || [ -z "${ONLY:-}" ]; then
  # the C game as the starter has it, with the program tables and the checks of this repository
  # (regenerated for this engine release) and the SDKs fetched here
  rm -rf "$st/programs" "$st/tests" "$st/deps"
  cp -r "$ROOT/examples/lanterntrail/programs" "$st/programs"
  cp -r "$ROOT/examples/lanterntrail/tests" "$st/tests"
  ln -sfn .. "$st/deps"
  configure_cart "$st"
  ninja -C "$st/$tree/cart-wgpu"
  # and with its hooks timed (examples/lanterntrail-c-timed)
  configure_cart "$ROOT/examples/lanterntrail-c-timed"
  ninja -C "$ROOT/examples/lanterntrail-c-timed/$tree/cart-wgpu"
  echo "built deps/cartwheel-starter/$tree/cart-wgpu/carts/lanterntrail.wasc (C)"
fi
