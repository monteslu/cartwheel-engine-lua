#!/usr/bin/env bash
# Build the carts: Lantern Trail in Lua on the player
# (examples/lanterntrail/build/cart-wgpu/carts/lanterntrail.wasc and
# lanterntrail_auto.wasc) and, for measuring against, the same game in C from
# the pinned starter (deps/cartwheel-starter/build/cart-wgpu/carts/). The
# first run fetches the engine SDK, Lua with the JIT, and the starter.
#   RELEASE=1 ./build.sh    carts as releases ship them (ThinLTO, wasm-opt)
#   ONLY=lua|c ./build.sh   one of the two
#   CMAKE_ARGS="-DCWL_JIT_OFF=ON" BUILD=build-nojit ONLY=lua ./build.sh   a variant in its own tree
. "$(dirname "$0")/scripts/lib.sh"
check_tools
host=$(host_target)
native=$(sdk "$host")
cart=$(sdk cart-wgpu)
lua_src >/dev/null
st=$(starter)
dev=$([ -n "${RELEASE:-}" ] && echo OFF || echo ON)
tree=${BUILD:-build}

# configure_cart <source dir> [cmake args...]: <source dir>/$tree/cart-wgpu
configure_cart() {
  local src=$1; shift
  cmake -S "$src" -B "$src/$tree/cart-wgpu" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -Dcartwheel_DIR="$cart/lib/cmake/cartwheel" -DCMAKE_TOOLCHAIN_FILE="$cart/cmake/cart.cmake" \
    -DCW_CWPACK="$native/bin/cwpack" -DCW_CART_DEV="$dev" "$@" >/dev/null
}

if [ "${ONLY:-lua}" = lua ] || [ -z "${ONLY:-}" ]; then
  game="$ROOT/examples/lanterntrail"
  # shellcheck disable=SC2086
  configure_cart "$game" ${CMAKE_ARGS:-}
  ninja -C "$game/$tree/cart-wgpu"
  echo "built examples/lanterntrail/$tree/cart-wgpu/carts/lanterntrail.wasc (Lua)"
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
  echo "built deps/cartwheel-starter/$tree/cart-wgpu/carts/lanterntrail.wasc (C)"
fi
