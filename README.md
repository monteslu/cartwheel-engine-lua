# cartwheel-engine-lua

Write [cartwheel](https://github.com/monteslu/cartwheel-engine) games in Lua. A prebuilt player (the engine,
Lua 5.4 and the [lua-wasm-jit](https://github.com/monteslu/lua-wasm-jit) runtime JIT) runs a game's `.lua`
files and assets, so changing a game needs no compiler, and a running game picks up edits as they are saved.

Work in progress: nothing is released yet. What is here is the first spike: the player as a cart, hand-written
bindings for the calls the starter game uses, and that game in Lua.

## What is here

| Path | What |
|---|---|
| `player/` | the player: `main.c` (the app, the Lua state, the collector, reload), `bind.c` (the `cw` table: the engine's calls), `nodetype.c` (node types written in Lua) and `overlay.c` (errors on screen) |
| `cmake/player.cmake` | `cwl_add_game(<name> PACK <roots.txt>)`: the player with a game's pack, as a cart |
| `patches/lua-wasm-jit/` | what the JIT needs inside a threaded cart (its modules import shared memory) |
| `examples/lanterntrail/` | the starter game, Lantern Trail, in Lua, with the starter's checks |
| `examples/bench/` | the binding benchmarks: the same loops in Lua and in C |
| `examples/lanterntrail-c-timed/` | the C starter game with its hooks timed, to measure the Lua port against |
| `tools/dev.mjs` | the dev loop: run a game and keep it in step with its files as they are saved ([docs/dev-loop.md](docs/dev-loop.md)) |
| `tools/` | `probe.mjs`, `measure.mjs`, `bench.mjs`, `dev-measure.mjs`: runs through the romdev server; `luac.mjs`: Lua source to bytecode for a release pack |
| `patches/wasmcart-native/` | the request file a running native player follows (`--debug-file`), for the dev loop there; `scripts/native-player.sh` builds a player with it |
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
(`local x, y, z = cw.node3d_position(node)`), so a frame of game code makes no garbage. `player/bind.c` lists the
shapes; `examples/lanterntrail/main.lua` is a whole game.

## Versions

Each release is built on one cartwheel engine release and carries its version plus an iteration number:
`0.117.8-1`, `0.117.8-2`, and so on. A new engine release starts again at `-1`.

## License

MIT (see [LICENSE](LICENSE)). Dependencies keep their own licenses.
