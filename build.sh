#!/usr/bin/env bash
# Build the player cart (examples/lanterntrail/build/cart-wgpu/carts/player.wasc, copied to build/player/ for the
# tools) and Lantern Trail in Lua packed onto it (carts/lanterntrail.wasc and
# lanterntrail_auto.wasc) and, for measuring against, the same game in C from
# the pinned starter (deps/cartwheel-starter/build/cart-wgpu/carts/); and Tramontane, a board game, in Lua
# (examples/tramontane) and in C (examples/tramontane-c), each beside the other. The
# first run fetches the engine SDK (and its API data), Lua with the JIT, and the starter. The bindings the player
# compiles (player/gen/) are generated and checked in: a build stops when they are stale (node tools/gen-bindings.mjs
# writes them again).
#   RELEASE=1 ./build.sh    carts as releases ship them (ThinLTO, wasm-opt, the .lua files as bytecode;
#                           CMAKE_ARGS=-DCWL_BYTECODE=OFF packs the source instead)
#   ONLY=lua|c ./build.sh   one of the two
#   NATIVE=1 ./build.sh     the benchmarks and the game as native programs too (examples/*/build/native)
#   CMAKE_ARGS="-DCWL_JIT_OFF=ON" BUILD=build-nojit ONLY=lua ./build.sh   a variant in its own tree
#   RELEASE=1 CMAKE_ARGS="-DCWL_SLOW_KEYS=ON" BUILD=build-slow ONLY=lua ./build.sh   the benchmark gate's control
. "$(dirname "$0")/scripts/lib.sh"
check_tools
host=$(host_target)
native=$(sdk "$host")
cart=$(sdk cart-wgpu)
lua_src >/dev/null
engine_tables >/dev/null # the program tables the prebuilt player links
three_src >/dev/null     # three.c (its runtime program builder), quickjs-ng and three.js
luac=$(luac_wasm) # a release packs bytecode
luarun_wasm >/dev/null # the plain interpreter the checks that need no GPU run a game's rules with
api_json >/dev/null
node "$ROOT/tools/gen-bindings.mjs" --check >/dev/null || { node "$ROOT/tools/gen-bindings.mjs" --check; exit 1; }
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
  echo "built examples/lanterntrail/$tree/cart-wgpu/carts/lanterntrail.wasc (Lua) and player.wasc (the player by itself)"
  # the player the tools pack games onto (tools/pack.mjs looks here): the plain build's, never a variant's
  if [ -z "${CMAKE_ARGS:-}" ]; then
    kind=$([ -n "${RELEASE:-}" ] && echo release || echo dev)
    mkdir -p "$ROOT/build/player"
    cp -f "$game/$tree/cart-wgpu/carts/player.wasc" "$ROOT/build/player/player-$kind.wasc.tmp"
    mv -f "$ROOT/build/player/player-$kind.wasc.tmp" "$ROOT/build/player/player-$kind.wasc"
    echo "the $kind player: build/player/player-$kind.wasc"
  fi
  # Tramontane, the board game, in Lua: packed onto the tree's player as anyone's game is (tools/pack.mjs, no compile)
  tm="$ROOT/examples/tramontane"
  mode=""
  [ -n "${RELEASE:-}" ] && [[ "${CMAKE_ARGS:-}" != *CWL_BYTECODE=OFF* ]] && mode="--release --luac $luac"
  # (tramontane_rulectl_auto: the self-playing game with one rule changed, the control of the comparison with C)
  for app in tramontane tramontane_auto tramontane_rulectl_auto; do
    roots=roots.txt; [ "$app" = tramontane_auto ] && roots=roots_auto.txt; [ "$app" = tramontane_rulectl_auto ] && roots=roots_rulectl.txt
    # shellcheck disable=SC2086
    node "$ROOT/tools/pack.mjs" "$tm" --roots $roots --name $app -o "$tm/$tree/cart-wgpu/carts/$app.wasc" \
      --player "$game/$tree/cart-wgpu/carts/player.wasc" --cwpack "$native/bin/cwpack" --work "$tm/$tree/packs/$app" -q $mode
  done
  echo "built examples/tramontane/$tree/cart-wgpu/carts/tramontane.wasc and tramontane_auto.wasc (Lua)"
  # the binding benchmarks: the same loops in Lua and in C
  # shellcheck disable=SC2086
  configure_cart "$ROOT/examples/bench" ${CMAKE_ARGS:-}
  ninja -C "$ROOT/examples/bench/$tree/cart-wgpu"
  echo "built examples/bench/$tree/cart-wgpu/carts/luabench.wasc and cbench.wasc"
  # the binding test: a call or more from every header family, in Lua and in C
  # shellcheck disable=SC2086
  configure_cart "$ROOT/examples/bindtest" ${CMAKE_ARGS:-}
  ninja -C "$ROOT/examples/bindtest/$tree/cart-wgpu"
  echo "built examples/bindtest/$tree/cart-wgpu/carts/bindtest.wasc and cbindtest.wasc"
  if [ -n "${NATIVE:-}" ]; then # natively too: the player with plain PUC Lua (no JIT outside a cart)
    for d in bench lanterntrail; do
      # shellcheck disable=SC2086
      cmake -S "$ROOT/examples/$d" -B "$ROOT/examples/$d/$tree/native" -G Ninja -DCMAKE_BUILD_TYPE=Release \
        -Dcartwheel_DIR="$native/lib/cmake/cartwheel" ${CMAKE_ARGS:-} >/dev/null
      ninja -C "$ROOT/examples/$d/$tree/native"
    done
    echo "built examples/bench/$tree/native/luabench_self and examples/lanterntrail/$tree/native/lanterntrail_auto"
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
  # Tramontane in C (examples/tramontane-c: the board game the Lua port is measured against)
  configure_cart "$ROOT/examples/tramontane-c"
  ninja -C "$ROOT/examples/tramontane-c/$tree/cart-wgpu"
  echo "built examples/tramontane-c/$tree/cart-wgpu/carts/tramontane.wasc and tramontane_auto.wasc (C)"
fi
