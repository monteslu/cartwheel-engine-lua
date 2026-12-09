# Shared by the scripts here: the tool check and the pinned dependencies
# (scripts/deps.lock, fetched into deps/ on first use). Sourced, not run.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPS="$ROOT/deps"
SDKS="$DEPS/cartwheel-sdk"

missing=()
need() { command -v "$1" >/dev/null 2>&1 || missing+=("$1: $2"); }
check_tools() {
  need cmake "3.20 or newer: https://cmake.org"
  need ninja "https://ninja-build.org"
  need curl "for fetching the engine SDK"
  need tar "for unpacking the engine SDK"
  need patch "for the patches in patches/"
  need node "Node.js 20 or newer: https://nodejs.org"
  if [ ${#missing[@]} -gt 0 ]; then
    echo "missing tools:" >&2
    printf '  %s\n' "${missing[@]}" >&2
    exit 1
  fi
}

host_target() {
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) echo linux-x64 ;;
    *) echo "the player cart builds on Linux x64 (the cart toolchain, wasi-sdk, runs there)" >&2; exit 1 ;;
  esac
}

sha_of() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -c1-16; }
sha_check() { if command -v sha256sum >/dev/null; then sha256sum -c --quiet -; else shasum -a 256 -c --quiet -; fi; }

# fetch_dep <lock name> <dir>: the archive pinned in scripts/deps.lock, unpacked into <dir>
# (once; again when the pin changes). Prints nothing when it is current.
fetch_dep() {
  local name=$1 dst=$2 line url ver sha
  line="$(grep -E "^$name[[:space:]]" "$ROOT/scripts/deps.lock")" || { echo "scripts/deps.lock pins no $name" >&2; exit 1; }
  read -r _ url ver sha <<< "$line"
  [ -f "$dst/.version" ] && [ "$(cat "$dst/.version")" = "$ver $sha" ] && return 0
  echo "fetching $name $ver" >&2
  mkdir -p "$DEPS/.dl"
  local tgz="$DEPS/.dl/${name##*:}-$ver.tar.gz"
  [ -f "$tgz" ] || { curl -fsSL "$url" -o "$tgz.part" && mv -f "$tgz.part" "$tgz"; } || { echo "download failed: $url" >&2; exit 1; }
  echo "$sha  $tgz" | sha_check || { echo "$tgz: sha256 mismatch" >&2; rm -f "$tgz"; exit 1; }
  rm -rf "$dst" && mkdir -p "$dst"
  tar -xzf "$tgz" -C "$dst" --strip-components=1
  echo "$ver $sha" > "$dst/.version"
  return 10 # fetched anew
}

# fetch_file <lock name> <file>: one pinned file (sha256 checked), fetched once
fetch_file() {
  local name=$1 dst=$2 line url ver sha
  line="$(grep -E "^$name[[:space:]]" "$ROOT/scripts/deps.lock")" || { echo "scripts/deps.lock pins no $name" >&2; exit 1; }
  read -r _ url ver sha <<< "$line"
  [ -f "$dst" ] && [ -f "$dst.version" ] && [ "$(cat "$dst.version")" = "$ver $sha" ] && return 0
  echo "fetching $name $ver" >&2
  mkdir -p "$(dirname "$dst")"
  curl -fsSL "$url" -o "$dst.part" || { echo "download failed: $url" >&2; exit 1; }
  echo "$sha  $dst.part" | sha_check || { echo "$dst: sha256 mismatch" >&2; rm -f "$dst.part"; exit 1; }
  mv -f "$dst.part" "$dst"
  echo "$ver $sha" > "$dst.version"
}

# api_json: the engine's API as data (its docs/api.json at the SDK's release), which the binding generator reads
api_json() {
  fetch_file file:cartwheel-api "$DEPS/cartwheel-api/api.json"
  echo "$DEPS/cartwheel-api/api.json"
}

# sdk <target>: the engine SDK's directory (cart-wgpu brings its own toolchain)
sdk() {
  local t=$1
  fetch_dep "cartwheel-sdk:$t" "$SDKS/$t" || [ $? -eq 10 ]
  case "$t" in
    cart-wgpu) "$SDKS/$t/scripts/fetch-deps.sh" --only wasi-sdk,binaryen >/dev/null ;;
  esac
  echo "$SDKS/$t"
}

# lua_src: Lua 5.4.7 with the JIT hooks, and the JIT, with this repository's patches: deps/lua-wasm-jit
# (its vendor/lua/src is patched in place; runtime/jit holds ljit.c)
# (unpacked again whenever the set of patches changes: deps/lua-wasm-jit/.patches names the set applied)
lua_src() {
  local d="$DEPS/lua-wasm-jit" rc=0 p set
  set="$(cat "$ROOT"/patches/lua-wasm-jit/*.patch | sha_of)"
  [ -f "$d/.patches" ] && [ "$(cat "$d/.patches")" = "$set" ] || rm -f "$d/.version"
  fetch_dep src:lua-wasm-jit "$d" || rc=$?
  if [ $rc -eq 10 ]; then
    ( cd "$d/vendor/lua" && patch -p1 --quiet --forward < "$d/runtime/jit/lua-5.4.7-jit.patch" )
    for p in "$ROOT"/patches/lua-wasm-jit/*.patch; do
      [ -f "$p" ] && ( cd "$d" && patch -p1 --quiet --forward < "$p" )
    done
    echo "$set" > "$d/.patches"
  elif [ $rc -ne 0 ]; then exit $rc; fi
  echo "$d"
}

# luac_wasm: the bytecode compiler tools/luac.mjs runs (tools/luac/main.c with the player's Lua, as a WASI
# program): build/tools/luac.wasm, rebuilt when its source or the Lua pin changes
luac_wasm() {
  local lua out="$ROOT/build/tools/luac.wasm" cc="$SDKS/cart-wgpu/deps/wasi-sdk/bin/clang" f srcs=()
  lua="$(lua_src)"
  if [ ! -f "$out" ] || [ "$ROOT/tools/luac/main.c" -nt "$out" ] || [ "$lua/.version" -nt "$out" ]; then
    mkdir -p "$(dirname "$out")"
    for f in lapi lcode lctype ldebug ldo ldump lfunc lgc llex lmem lobject lopcodes lparser lstate lstring ltable ltm lundump lvm lzio lauxlib; do
      srcs+=("$lua/vendor/lua/src/$f.c")
    done
    "$cc" --target=wasm32-wasip1 -O2 -mllvm -wasm-enable-sjlj -Dl_signalT=int -w -I"$lua/vendor/lua/src" -I"$lua/runtime/jit" \
      "$ROOT/tools/luac/main.c" "${srcs[@]}" -lsetjmp -o "$out"
  fi
  echo "$out"
}

# luarun_wasm: a plain interpreter of the player's Lua (tools/luarun/main.c as a WASI program) that tools/luarun.mjs
# runs under Node: build/tools/luarun.wasm. A game's Lua that needs no engine (its rules) runs with it, with no GPU.
luarun_wasm() {
  local lua out="$ROOT/build/tools/luarun.wasm" cc="$SDKS/cart-wgpu/deps/wasi-sdk/bin/clang" f srcs=()
  lua="$(lua_src)"
  if [ ! -f "$out" ] || [ "$ROOT/tools/luarun/main.c" -nt "$out" ] || [ "$lua/.version" -nt "$out" ]; then
    mkdir -p "$(dirname "$out")"
    for f in lapi lcode lctype ldebug ldo ldump lfunc lgc llex lmem lobject lopcodes lparser lstate lstring ltable ltm lundump lvm lzio lauxlib \
             lbaselib ltablib lstrlib lmathlib lutf8lib; do
      srcs+=("$lua/vendor/lua/src/$f.c")
    done
    "$cc" --target=wasm32-wasip1 -O2 -mllvm -wasm-enable-sjlj -Dl_signalT=int -D_WASI_EMULATED_PROCESS_CLOCKS -w -I"$lua/vendor/lua/src" -I"$lua/runtime/jit" \
      "$ROOT/tools/luarun/main.c" "${srcs[@]}" -lsetjmp -lwasi-emulated-process-clocks -o "$out"
  fi
  echo "$out"
}

# engine_tables: the program tables the engine release ships beside its samples, templates and games (each a
# manifest of states and the C generated from it for this release): deps/cartwheel-engine-tables. Only those files
# are unpacked from the engine's source archive. The prebuilt player links them (cmake/player.cmake).
engine_tables() {
  local d="$DEPS/cartwheel-engine-tables" line url ver sha tgz
  line="$(grep -E "^src:cartwheel-engine[[:space:]]" "$ROOT/scripts/deps.lock")" || { echo "scripts/deps.lock pins no src:cartwheel-engine" >&2; exit 1; }
  read -r _ url ver sha <<< "$line"
  if [ ! -f "$d/.version" ] || [ "$(cat "$d/.version")" != "$ver $sha" ]; then
    echo "fetching the engine's program tables $ver" >&2
    mkdir -p "$DEPS/.dl"
    tgz="$DEPS/.dl/cartwheel-engine-$ver.tar.gz"
    [ -f "$tgz" ] || { curl -fsSL "$url" -o "$tgz.part" && mv -f "$tgz.part" "$tgz"; } || { echo "download failed: $url" >&2; exit 1; }
    echo "$sha  $tgz" | sha_check || { echo "$tgz: sha256 mismatch" >&2; rm -f "$tgz"; exit 1; }
    rm -rf "$d" && mkdir -p "$d"
    tar -xzf "$tgz" -C "$d" --strip-components=1 --wildcards '*/programs/*.txt' '*/programs/*_gl.c' '*/programs/*_wgpu.c'
    rm -f "$tgz" # 28 MB kept for nothing: the tables are unpacked
    echo "$ver $sha" > "$d/.version"
  fi
  echo "$d"
}

# three_src: three.c at the engine's pin with patches/three.c applied (its renderer and runtime program builder,
# which the prebuilt player compiles: cmake/player.cmake), and what the builder embeds, quickjs-ng and the three.js
# package: deps/three.c-src, deps/quickjs, deps/three.js
three_src() {
  local d="$DEPS/three.c-src" rc=0 p set
  set="$(cat "$ROOT"/patches/three.c/*.patch | sha_of)"
  [ -f "$d/.patches" ] && [ "$(cat "$d/.patches")" = "$set" ] || rm -f "$d/.version"
  fetch_dep src:three.c "$d" || rc=$?
  if [ $rc -eq 10 ]; then
    for p in "$ROOT"/patches/three.c/*.patch; do
      [ -f "$p" ] && ( cd "$d" && patch -p1 --quiet --forward < "$p" )
    done
    echo "$set" > "$d/.patches"
  elif [ $rc -ne 0 ]; then exit $rc; fi
  fetch_dep src:quickjs "$DEPS/quickjs" || [ $? -eq 10 ]
  fetch_dep src:three.js "$DEPS/three.js" || [ $? -eq 10 ]
  echo "$d"
}

# starter: the pinned C starter game (Lantern Trail's art, scenes and C sources): deps/cartwheel-starter
starter() {
  fetch_dep src:cartwheel-starter "$DEPS/cartwheel-starter" || [ $? -eq 10 ]
  echo "$DEPS/cartwheel-starter"
}

# pirates_assets: the art, sound, scene and baked light of Pirates (examples/pirates in Lua, examples/pirates-c in
# C), one file at a time from the commit the C was copied at (examples/pirates/assets.lock: sha256 and path a line):
# deps/pirates-assets
pirates_assets() {
  local d="$DEPS/pirates-assets" lock="$ROOT/examples/pirates/assets.lock" base commit sha path
  base="$(sed -n 's/^base //p' "$lock")"; commit="$(sed -n 's/^commit //p' "$lock")"
  if [ ! -f "$d/.version" ] || [ "$(cat "$d/.version")" != "$(sha_of < "$lock")" ]; then
    echo "fetching Pirates' assets at ${commit:0:7}" >&2
    while read -r sha path; do
      case "$sha" in '#'*|commit|base|'') continue ;; esac
      if [ ! -f "$d/$path" ] || ! echo "$sha  $d/$path" | sha_check 2>/dev/null; then
        mkdir -p "$(dirname "$d/$path")"
        curl -fsSL "$base/$path" -o "$d/$path.part" || { echo "download failed: $base/$path" >&2; exit 1; }
        echo "$sha  $d/$path.part" | sha_check || { echo "$d/$path: sha256 mismatch" >&2; rm -f "$d/$path.part"; exit 1; }
        mv -f "$d/$path.part" "$d/$path"
      fi
    done < "$lock"
    sha_of < "$lock" > "$d/.version"
  fi
  echo "$d"
}

# searchbench_wasm: tools/searchbench (what a call from the engine's search into Lua rules costs, with no GPU): the
# player's Lua with the JIT, the engine's search out of the SDK's library (or the search.c named by CWL_SEARCH_SRC, with
# its header's directory in CWL_SEARCH_INC: an engine change tried before a release has it), player/search.c and
# Tramontane's C rules, as build/tools/searchbench.wasm, which tools/searchbench.mjs runs under Node
searchbench_wasm() {
  local lua out="$ROOT/build/tools/searchbench${CWL_SEARCH_SRC:+-engine}.wasm" sdk="$SDKS/cart-wgpu" f srcs=() exports=() n work
  local cc="$SDKS/cart-wgpu/deps/wasi-sdk/bin/clang" ar="$SDKS/cart-wgpu/deps/wasi-sdk/bin/ar" tm="$ROOT/examples/tramontane-c"
  lua="$(lua_src)"
  # (built again when any of its sources is newer, or when a changed JIT or search is tried)
  if [ -f "$out" ] && [ -z "${CWL_SEARCH_SRC:-}${CWL_LJIT_SRC:-}${SB_CFLAGS:-}" ]; then
    local stale=0
    for f in "$ROOT"/tools/searchbench/*.[ch] "$ROOT/player/search.c" "$lua/runtime/jit/ljit.c" "$lua/.version" "$lua/.patches" "$tm/src/rules.c" "$sdk/.version" "$ROOT/scripts/lib.sh"; do
      [ "$f" -nt "$out" ] && stale=1
    done
    [ $stale -eq 0 ] && { echo "$out"; return 0; }
  fi
  work="$ROOT/build/tools/searchbench.o"
  mkdir -p "$work"
  for f in lapi lcode lctype ldebug ldo ldump lfunc lgc llex lmem lobject lopcodes lparser lstate lstring ltable ltm lundump lvm lzio lauxlib \
           lbaselib ltablib lstrlib lmathlib lutf8lib ldblib; do
    srcs+=("$lua/vendor/lua/src/$f.c")
  done
  local ljit="${CWL_LJIT_SRC:-$lua/runtime/jit/ljit.c}" # (CWL_LJIT_SRC: a changed JIT tried before it is a patch)
  srcs+=("$ljit")
  for n in $(grep -oE '^JIT_EXPORT .*luaJ_h_[a-z0-9_]+ *\(' "$ljit" | grep -oE 'luaJ_h_[a-z0-9_]+'); do exports+=("-Wl,--export=$n"); done
  local search=("$work/search.c.obj") inc=()
  if [ -n "${CWL_SEARCH_SRC:-}" ]; then search=("$CWL_SEARCH_SRC"); inc=(-I"${CWL_SEARCH_INC:?CWL_SEARCH_INC: the directory holding cartwheel/search.h}" -DSB_ENGINE_SEARCH=1)
  else ( cd "$work" && "$ar" x "$sdk/lib/nolto/libcartwheel.a" search.c.obj ); fi
  ( cd "$work" && "$ar" x "$sdk/lib/nolto/libcartwheel.a" misc.c.obj dmath.c.obj )
  "$cc" --target=wasm32-wasip1-threads -pthread -O3 -DNDEBUG -mllvm -wasm-enable-sjlj -DLJIT -DLUAJ_SHARED_MEMORY -include "$ROOT/player/luacart.h" \
    -ffp-contract=off -fno-fast-math -w -DCWL_SEARCH_STANDALONE -DSB_HAVE_BINDING ${SB_CFLAGS:-} \
    "${inc[@]}" -I"$lua/vendor/lua/src" -I"$lua/runtime/jit" -I"$sdk/include" -I"$tm" -I"$tm/src" -I"$ROOT/tools/searchbench" -I"$ROOT/player" \
    "$ROOT/tools/searchbench/main.c" "$ROOT/tools/searchbench/stubs.c" "$ROOT/player/search.c" "${srcs[@]}" "$tm/src/rules.c" "$tm/boardkit/bk_game.c" "${search[@]}" "$work/misc.c.obj" "$work/dmath.c.obj" \
    -lsetjmp -Wl,--import-memory,--export-memory,--max-memory=1073741824 -Wl,--export-table -Wl,--growable-table "${exports[@]}" -o "$out"
  echo "$out"
}
