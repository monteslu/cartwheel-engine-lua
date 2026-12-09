#!/usr/bin/env bash
# The arena (player/arena.c) under a random load, natively, with the address and undefined-behaviour
# sanitizers: player/tests/arena_fuzz.c. Then the control: the same test on an arena built with a deliberate fault
# (CWL_ARENA_CONTROL: a split range keeps its old size, so two blocks share bytes), which must fail.
#   scripts/test-arena.sh [operations]
. "$(dirname "$0")/lib.sh"
native=$(sdk "$(host_target)")
lua=$(lua_src)
out="$ROOT/build/arena"
mkdir -p "$out"
build() { # <output> [flags...]
  local o=$1; shift
  ${CC:-cc} -std=gnu17 -O1 -g -fsanitize=address,undefined -fno-sanitize-recover=undefined -Wall -Wextra -Werror \
    -DCWL_ARENA_MB=1 -DCWL_ARENA_GROW_MB=1 "$@" -isystem "$native/include" -isystem "$native/deps/three.c/include" -isystem "$lua/vendor/lua/src" -I"$ROOT/player" \
    "$ROOT/player/arena.c" "$ROOT/player/tests/arena_fuzz.c" -o "$o"
}
build "$out/arena_fuzz"
"$out/arena_fuzz" "${1:-2000000}"
build "$out/arena_fuzz_control" -DCWL_ARENA_CONTROL=1
if "$out/arena_fuzz_control" "${1:-2000000}" > "$out/control.log" 2>&1; then
  echo "FAIL arena control: the arena with a deliberate fault passed the test"
  exit 1
fi
echo "ok   arena control: the arena with a deliberate fault fails, as it must ($(grep -m1 -E 'FAIL|ERROR' "$out/control.log" | cut -c1-120))"
