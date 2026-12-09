# cartwheel-engine-lua

Write [cartwheel](https://github.com/monteslu/cartwheel-engine) games in Lua. A prebuilt player (the engine,
Lua 5.4 and the [lua-wasm-jit](https://github.com/monteslu/lua-wasm-jit) runtime JIT) runs a game's `.lua`
files and assets, so changing a game needs no compiler, and a running game picks up edits as they are saved.

Work in progress: nothing is released yet. What is here: the player as a cart, the engine's API bound for Lua by a
generator (2,912 of the engine's and three.c's 2,974 public functions at engine 0.117.8), and the starter game in Lua.

## What is here

| Path | What |
|---|---|
| `player/` | the player: `main.c` (the app, the Lua state, the collector, reload), `bind.h` and `bind.c` (the idioms of the `cw` table and the few bindings written by hand), `gen/` (the generated bindings, one file a header), `nodetype.c` (node types written in Lua), `overlay.c` (errors on screen), `arena.c` (Lua's own memory, so its addresses repeat run to run) and `signals.c` (signal callbacks, released when their node is freed) |
| `tools/gen-bindings.mjs`, `tools/bindgen/` | the binding generator: from the pinned engine's API data and three.c's header to `player/gen/` and `docs/api/` |
| `docs/api/` | the Lua API reference, generated from the headers' own comments |
| `api/` | what the generator and its checks go by: the functions left out, each with its reason (`exclusions.txt`), the calls C games make (`used-by-games.txt`), what the SDK's libraries define (`symbols.txt`) |
| `tests/` | the checks: coverage (every public function is bound, or listed with a reason), the binding test against C, identity of the Lua game with the C game, the boundary-cost gate |
| `cmake/player.cmake` | `cwl_add_game(<name> PACK <roots.txt>)`: the player with a game's pack, as a cart |
| `patches/lua-wasm-jit/` | what the JIT needs inside a threaded cart (its modules import shared memory), and `math.fround` computed inline by compiled code, with its test and must-fail builds |
| `examples/lanterntrail/` | the starter game, Lantern Trail, in Lua, with the starter's checks |
| `examples/bench/` | the binding benchmarks: the same loops in Lua and in C |
| `examples/bindtest/` | the binding test: calls from every header family, in Lua and in C |
| `examples/lanterntrail-c-timed/` | the C starter game with its hooks timed, to measure the Lua port against |
| `tools/dev.mjs` | the dev loop: run a game and keep it in step with its files as they are saved ([docs/dev-loop.md](docs/dev-loop.md)) |
| `tools/` | `probe.mjs`, `measure.mjs`, `bench.mjs`, `dev-measure.mjs`: runs through the romdev server; `luac.mjs`: Lua source to bytecode for a release pack |
| `patches/wasmcart-native/` | the request file a running native player follows (`--debug-file`), for the dev loop there; `scripts/native-player.sh` builds a player with it |
| `tools/` (timing and checks) | through the romdev server: `rounds.mjs` (several builds timed in rounds), `hashes.mjs` (the same game state from two builds), `order.mjs` (the same addresses and `pairs()` order on every run), `restarts.mjs` (nothing left behind by a level restart), `fround-bench.mjs`; `native-frame.mjs` times the game as a native program and in wasmcart-native; `scripts/test-arena.sh` tests the arena |
| `scripts/deps.lock` | the engine SDK, lua-wasm-jit and the starter this builds against (sha256-pinned) |

## Build

Linux x64, with cmake, ninja, curl, patch and Node 20 or later:

```sh
./build.sh              # development carts (seconds to link)
RELEASE=1 ./build.sh    # carts as releases ship them
```

Then `node tools/dev.mjs examples/lanterntrail` runs the game and takes every save of its `.lua` files while it
runs ([docs/dev-loop.md](docs/dev-loop.md)). A release build packs the files as bytecode.

The first run fetches the engine SDK (and its cart toolchain), Lua 5.4.7 with the JIT, and the C starter game
whose art, scenes and C build the example uses. The carts land in `examples/<name>/build/cart-wgpu/carts/`.

## A game in Lua

`main.lua` in the pack defines up to three global functions, the hooks a C game gives the engine:

```lua
function init() end              -- once, the engine is up
function fixed_update(dt) end    -- one simulation tick
function render(alpha) end       -- one drawn frame
```

The engine's calls are the table `cw`, by their C names without the prefix: `cw_node_get` is `cw.node_get`.
`persist` is the table that outlives a reload: state kept there (or in nodes) is still there after a save.
A node is a value with its properties by name (`node.visible = false`); vectors go in and out as plain numbers
(`local x, y, z = cw.node3d_position(node)`), so a frame of game code makes no garbage; a C struct is a table of
its fields. [docs/api](docs/api/README.md) has the shapes and every call; `examples/lanterntrail/main.lua` is a
whole game.

## The bindings

`player/gen/` and `docs/api/` are written by `node tools/gen-bindings.mjs` and checked in; `--check` (which
`./build.sh` runs) fails when they are stale. The generator reads the engine's `docs/api.json` at the pinned release
and three.c's `three.h`, and applies the shapes of `player/bind.h` to each signature (`tools/bindgen/plan.mjs` has
the rules, `tools/bindgen/overrides.mjs` the few facts a signature does not carry). What it cannot bind is in
`api/exclusions.txt` with the reason, or written by hand in `player/bind.c`.

```sh
node tests/run.mjs static   # generated files current, coverage and its controls, the binding test's families
node tests/run.mjs gpu      # through romdev: the Lua game plays the C game, the bindings answer as C does
node tests/run.mjs bench    # through romdev, release carts: the boundary-cost gate and its control
```

Moving to another engine release: change the pins in `scripts/deps.lock`, run `./build.sh` once (it fetches),
`node tools/bindgen/scan-symbols.mjs`, `node tools/gen-bindings.mjs`, then `node tests/coverage.mjs`: it names every
new function that is neither bound nor listed.

## The same run every time

A run of a Lua game repeats exactly, on every host and backend:

- Lua's memory is a private arena (`player/arena.c`, 32 MB of the cart's static memory; `-DCWL_ARENA_MB=<n>`), apart
  from the heap the engine's threads share. An object's address, and so the order `pairs()` walks a table keyed by
  tables, functions or nodes, is the same on every run. A table keyed by light userdata (three.c objects) still
  follows the engine's heap: do not let game logic depend on its order.
- The string hash seed, `math.random`'s seed and `table.sort`'s pivot are fixed.
- `math.fround(x)` is `x` as the nearest 32-bit float. A game that must match C code holding floats rounds with
  it at every operation; compiled code does that inline, without a call.
- The collector runs only in a step after a frame that allocated (incremental by default; `-DCWL_GC_GEN=ON` or the
  debug request `lua_gc gen` makes it generational).

## Versions

Each release is built on one cartwheel engine release and carries its version plus an iteration number:
`0.117.8-1`, `0.117.8-2`, and so on. A new engine release starts again at `-1`.

## License

MIT (see [LICENSE](LICENSE)). Dependencies keep their own licenses.
