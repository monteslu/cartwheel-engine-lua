# cartwheel-engine-lua

Write [cartwheel](https://github.com/monteslu/cartwheel-engine) games in Lua. A prebuilt player (the engine,
Lua 5.4 and the [lua-wasm-jit](https://github.com/monteslu/lua-wasm-jit) runtime JIT) runs a game's `.lua`
files and assets, so changing a game needs no compiler, and a running game picks up edits as they are saved.

## Quick start

Download the archive for your system from the [latest release](https://github.com/monteslu/cartwheel-engine-lua/releases/latest)
(`<v>` is its version):

| System | File |
|---|---|
| Linux x64 | `cartwheel-lua-<v>-linux-x64.tar.gz` |
| Linux arm64 | `cartwheel-lua-<v>-linux-arm64.tar.gz` |
| macOS, Apple silicon | `cartwheel-lua-<v>-macos-arm64.tar.gz` |
| macOS, Intel | `cartwheel-lua-<v>-macos-x64.tar.gz` |
| Windows x64 | `cartwheel-lua-<v>-windows-x64.zip` |

The link is `https://github.com/monteslu/cartwheel-engine-lua/releases/download/v<v>/<file>`. Unpack it and make a
game. Nothing else to install: the archive holds the `cartwheel-lua` command, the native player, the asset packer,
the player carts, the starter template and the docs.

```sh
tar -xzf cartwheel-lua-<v>-linux-x64.tar.gz      # on Windows: extract the .zip
cd cartwheel-lua-<v>-linux-x64
./cartwheel-lua new mygame                        # cartwheel-lua.exe on Windows
./cartwheel-lua run mygame                        # the game in a window
```

Now edit `mygame/main.lua` and save: the running game takes the change where it stands, with its state kept. An
error shows on screen with its file and line, and the game keeps the code it had until a save that works.

```sh
./cartwheel-lua pack mygame --release             # mygame/build/mygame.wasc
./cartwheel-lua export mygame                     # mygame/build/export/: a game folder to give away
```

A `.wasc` is a [wasmcart](https://github.com/wasmcart/wasmcart) cart: the same file runs in any wasmcart host, in a
browser, under Node, in the native players and in RetroArch. `export` puts it beside a native player with a
launcher, for this system or another (`--target all`).

Then: [docs/api](docs/api/README.md) (every call of the `cw` table), the examples (`examples/glowyard` is a whole
game in one Lua file and one scene file; `examples/lanterntrail`, `examples/tramontane` and `examples/pirates`
are larger), [docs/dev-loop.md](docs/dev-loop.md) (what a reload keeps), and [AGENTS.md](AGENTS.md) for coding
agents (the same loop through romdev). `cartwheel-lua help` lists the commands.

macOS: a file downloaded in a browser is marked as from the internet, and the unsigned program is refused; clear
the mark with `xattr -dr com.apple.quarantine cartwheel-lua-<v>-macos-*` (a download with `curl` has none).

## With Node instead

The whole engine API is there as the table `cw` (2,919 of the engine's and three.c's 2,983 public functions at
engine 0.121.0). The same tools run under Node 20 or later on any system:

1. Install [Node.js](https://nodejs.org) 20 or later.
2. Download `cartwheel-lua-tools-<version>.zip` from a [release](https://github.com/monteslu/cartwheel-engine-lua/releases)
   and unpack it anywhere.

That is all. The first pack downloads the player cart and the engine's asset packer for your machine into a cache
(each checked against its SHA-256); nothing is compiled. Below, `tools/` is the directory in that archive, and
`node tools/cartwheel-lua.mjs` is the `cartwheel-lua` command.

## Make a game

Copy `templates/starter` and give it a name (`app` and `name` in its `project.cwproj`):

| File | What |
|---|---|
| `main.lua` | the game |
| `main.cwscene` | the world: nodes and their properties |
| `project.cwproj` | settings and the input map |
| `roots.txt` | what ships: `main.lua`, other `.lua` files, the main scene (what a scene refers to comes along) |

`main.lua` defines up to three global functions, the hooks a C game gives the engine:

```lua
function init() end              -- once, the engine is up
function fixed_update(dt) end    -- one simulation tick
function render(alpha) end       -- one drawn frame
```

The engine's calls are the table `cw`, by their C names without the prefix: `cw_node_get` is `cw.node_get`.
`persist` is the table that outlives a reload: state kept there (or in nodes) is still there after a save.
A node is a value with its properties by name (`node.visible = false`); vectors go in and out as plain numbers
(`local x, y, z = cw.node3d_position(node)`), so a frame of game code makes no garbage; a C struct is a table of
its fields. [docs/api](docs/api/README.md) has the shapes and every call. `examples/glowyard` is a whole small game
in one Lua file and one scene file; `examples/lanterntrail/main.lua` is a larger one with menus, sound and saves.

Any material and any mix of lights draws: the player carries the programs for the common ones and makes the
others the first time they are drawn ([docs/packaging.md](docs/packaging.md), "The player's programs").

## The dev loop

```sh
node tools/dev.mjs mygame
```

runs the game and takes every save of its `.lua` files while it runs: the files run again, `persist` and the nodes
stay, and the game carries on where it was, in well under a second. A file that does not compile, or code that
fails, shows on screen with its file and line while the game goes on with the code it had.
It runs the game on a [romdev](https://github.com/monteslu/romdev) server, or in a window in wasmcart-native
(`--host native --player <wasmcart-run>`). [docs/dev-loop.md](docs/dev-loop.md) has the rules and what each host needs.

## Pack

```sh
node tools/pack.mjs mygame             # mygame/build/<app>.wasc, the dev cart
node tools/pack.mjs mygame --release   # the cart to ship: the optimized player, Lua as bytecode
```

A `.wasc` runs in any [wasmcart](https://github.com/wasmcart/wasmcart) host: a browser, RetroArch, a phone.

Give the cart its art before you ship it: launchers show a cart's own pictures, and a cart without them is a blank
tile. Put an icon, a cover, 3 to 6 screenshots of real play, a background, a logo and the title screen in the game's
`art/` directory (`templates/starter/art/README.md` lists the files and sizes; wasmcart's
[art guide](https://github.com/wasmcart/wasmcart/blob/main/docs/art.md) says what each is), and set `art = art`,
`title`, `description` and `author` in `project.cwproj`. Every pack then carries them, and

```sh
npx wasmcart check mygame/build/mygame.wasc
```

says what the cart still lacks.
For a native program of it:

```sh
node tools/export-native.mjs mygame --target linux-x86_64   # or macos-aarch64, windows-x86_64, ..., all
```

makes a folder with the game, wasmcart-native's player and a launcher, on any machine for any target. For a
release of a game, every package at once, named as a game's GitHub release attaches them:

```sh
node tools/export-native.mjs mygame --release   # out: the .wasc, Linux .tar.gz and .AppImage (x64, arm64), Windows,
                                                # macOS .app zips (arm64, x64), the Android APK
```

`templates/starter` is a whole game repository that does this in CI on every tag (its README, "Releases").
[docs/packaging.md](docs/packaging.md) has the options, what each package needs, and how a pack is made.

## Versions

Each release is built on one cartwheel engine release and carries its version plus an iteration number:
`0.117.8-1`, `0.117.8-2`, and so on. A new engine release starts again at `-1`. The tag is `v0.117.8-1`, and
[CHANGELOG.md](CHANGELOG.md) names the engine each release pins.

Semver tools read the `-1` as a pre-release: `0.117.8-1` sorts before `0.117.8`, and a range such as `^0.117.8`
does not match it. Pin the exact tag.

# Working on the player itself

Everything below is for changing this repository: the player, the bindings, the checks. Making a game needs none
of it.

## What is here

| Path | What |
|---|---|
| `player/` | the player: `main.c` (the app, the Lua state, the collector, reload), `bind.h` and `bind.c` (the idioms of the `cw` table and the few bindings written by hand), `gen/` (the generated bindings, one file a header), `nodetype.c` (node types written in Lua), `overlay.c` (errors on screen), `arena.c` (Lua's own memory, so its addresses repeat run to run) and `signals.c` (signal callbacks, released when their node is freed) |
| `tools/gen-bindings.mjs`, `tools/bindgen/` | the binding generator: from the pinned engine's API data and three.c's header to `player/gen/` and `docs/api/` |
| `docs/api/` | the Lua API reference, generated from the headers' own comments |
| `api/` | what the generator and its checks go by: the functions left out, each with its reason (`exclusions.txt`), the calls C games make (`used-by-games.txt`), what the SDK's libraries define (`symbols.txt`) |
| `tests/` | the checks: coverage (every public function is bound, or listed with a reason), the binding test against C, identity of the Lua game with the C game, the boundary-cost gate |
| `player/programs.c`, `player/boot/` | the programs the player draws materials with (the engine release's tables, merged, and the runtime builder's hook), and the screen the player shows with no game packed |
| `cmake/player.cmake` | the player cart of a build tree, and `cwl_add_game(<name> PACK <roots.txt>)`: a game packed onto it |
| `tools/pack.mjs`, `tools/export-native.mjs` | a game's files onto the player, in plain Node; a packed game as a native program ([docs/packaging.md](docs/packaging.md)) |
| `templates/starter/` | what a new game starts from |
| `examples/glowyard/` | a second game, of Lua and a scene file alone, with surfaces and lights the starter game has none of |
| `patches/three.c/` | three.c's runtime program builder made to load the engine's shading parts, build shadow casters, and say what it built |
| `scripts/release.mjs`, `.github/workflows/` | a release's rules, files and notes; the CI and release workflows |
| `tools/cartwheel-lua.mjs`, `tools/sea-main.cjs` | the `cartwheel-lua` command (new, run, pack, export, dev), and the entry point that makes it a program with Node built in for each system's archive (`scripts/release.mjs system`; `.github/workflows/systems.yml` builds each on its own system and uses it there) |
| `cmake/cwpack/`, `scripts/build-cwpack.sh` | the engine's asset packer built alone from the pinned engine source, for the system the engine ships no SDK for (Intel Macs); on Linux it packs the same carts, byte for byte, as the SDK's |
| `AGENTS.md` | how a coding agent makes a game with this: romdev, the dev loop, the rules |
| `patches/lua-wasm-jit/` | what the JIT needs inside a threaded cart (its modules import shared memory); `math.fround` computed inline by compiled code; shifts inline, bitwise operations kept in locals by specialized code and integer `for` loops prepared inline (a game's rules are made of them); the time compiling takes, for the player's debug fields; a limit on the modules compiled a frame (the player sets 3 once a game is loaded, so the functions that turn hot in the same frame do not stall it together; a function run a thousand times within one frame is compiled at once); each with its test and must-fail builds |
| `player/search.c` | the engine's game-tree search over rules written in Lua, bound by hand: a state can be a Lua table, and a call from the search into a rule is a plain call out of stack slots (16 ns where the generated shape took 45) |
| `examples/lanterntrail/` | the starter game, Lantern Trail, in Lua, with the starter's checks |
| `examples/bench/` | the binding benchmarks: the same loops in Lua and in C |
| `examples/bindtest/` | the binding test: calls from every header family, in Lua and in C |
| `examples/lanterntrail-c-timed/` | the C starter game with its hooks timed, to measure the Lua port against |
| `examples/tramontane/` | a board game in Lua: Tramontane, a source port of the C game beside it (two fleets, sixteen wind cards, computer seats that think with the engine's game-tree search over rules written in Lua), with the board-game kit it is built on in Lua (`boardkit/`) and the game's checks (`tests/run.mjs`): the same checks run either build, and the Lua game's state hash is the C game's frame for frame |
| `examples/tramontane-c/` | the same game in C, copied from cartwheel-boardgames at a recorded commit (`SOURCE`), with its kit: what the Lua port is checked and timed against |
| `tools/luarun.mjs` | a game's Lua that needs no engine (its rules) run by the player's own Lua as a plain interpreter under Node: checks with no GPU |
| `examples/pirates/` | the action example: Pirates, a naval game for four (ships, cannon fire, cargo, AI captains that sail by the wind), in Lua, a source port of the C game beside it; `tests/` is the C game's own checks, one set for both builds (`node examples/pirates/tests/run.mjs [check ...] [--build lua\|c]`) |
| `examples/pirates-c/` | the same game in C, its sources as more-cartwheel-examples has them at the commit in `examples/pirates/assets.lock` (the assets are fetched from there), built against this repository's engine release; `timed/bench.c` adds the timed hooks and the `pirates_bench` request the Lua port has too |
| `tools/pirates-hash.mjs`, `tools/pirates-bench.mjs`, `tools/pairs.mjs` | the two builds' state at the same frames under one pad schedule; each piece of the game timed an object in both; a paired A/B timing log read back |
| `tools/searchbench.mjs`, `tools/searchbench/` | what the engine's search costs over rules in Lua, piece by piece, beside the same rules in C, with no GPU: the player's Lua with the JIT, the engine's own search and `player/search.c` as one program under Node (`bench.lua`: a call from C into Lua four ways, each rule by itself, a search a step at a time, what the JIT compiled; `check.lua`: the binding's own checks) |
| `tools/allocs.mjs` | which lines of a running game allocate, and which frames are long and why (functions compiled in them, the collector's step), through the romdev server |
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

The first run fetches the engine SDK (and its cart toolchain), the engine's program tables, three.c with what its
runtime builder embeds, Lua 5.4.7 with the JIT, and the C starter game whose art, scenes and C build the example
uses. The carts land in `examples/<name>/build/cart-wgpu/carts/`: `player.wasc` is the one link of a tree, and
each game there is packed onto it by `tools/pack.mjs`, as a released player takes a game. The player is copied to
`build/player/`, where the tools look for it.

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
node tests/run.mjs packed   # through romdev: a game never compiled draws everything on the release player
node examples/tramontane/tests/run.mjs static   # the board game, C and Lua side by side, no GPU: rules, their speed, prompts
node examples/tramontane/tests/run.mjs gpu      # through romdev, both builds: the same game state, the game's gates, contrast, flashes, grounding
```

Moving to another engine release: change the engine's pins in `scripts/deps.lock` (every SDK, the API data, the
engine source the program tables come from, three.c's when the engine moved it), run `./build.sh` once (it fetches),
`node tools/bindgen/scan-symbols.mjs`, `node tools/gen-bindings.mjs`, then `node tests/coverage.mjs`: it names every
new function that is neither bound nor listed.

## Rules under the engine's search

A computer seat that thinks with the engine's game-tree search (`cw.search_*`) calls the game's rules tens of
thousands of times a tick, so this is where a board game in Lua spends its frame. What the example does
(`examples/tramontane/rules.lua`, `boardkit/bk_cpu.lua`), and what each step was worth there (a Hard seat's thinking
tick: 11.0 ms before, 3.3 ms after, the C game's 1.8 ms):

- Hand `cw.search_new` the rules table itself, with `new_state`: a state is then a Lua table, moves and scores come
  back in tables the player owns, and a call from the search into a rule costs 16 ns (the generated shape, with a
  wrapper that looked the state up by a block's address, cost 45 ns and the wrapper).
- Keep the tables the rules read as arrays with no holes (index from 1, every slot filled): compiled code reads an
  array slot in 2 to 3 ns and calls a helper for anything else. Fold two lookups into one where a table can hold the
  answer (a reach list as bits, with its count in the high bits).
- Shifts, `&`, `|` and `~` on integers are a nanosecond or two in compiled code, so squares as bits of one integer
  beat a table of squares. `#t` and a call to another Lua function are 6 to 9 ns each: keep them out of the innermost
  loop.
- List the search's moves already in priority order and give it no `priority`: the search then asks nothing per
  move (`rules.lua`'s `search_moves`; the order is checked against a sort by `priority` at every position of 200
  games).

`node tools/searchbench.mjs` times all of it beside the C rules with no GPU; `node examples/tramontane/tests/search.mjs`
is the check that holds it (the same move after the same positions as C, every rule compiled, the time under a
bound, each with its control). `node tools/allocs.mjs <cart>` names the lines of a running game that allocate and
the frames that are long.

## The same run every time

A run of a Lua game repeats exactly, on every host and backend:

- Lua's memory is a private arena (`player/arena.c`, 32 MB of the cart's static memory; `-DCWL_ARENA_MB=<n>`), apart
  from the heap the engine's threads share. An object's address, and so the order `pairs()` walks a table keyed by
  tables, functions or nodes, is the same on every run. A table keyed by light userdata (three.c objects) still
  follows the engine's heap: do not let game logic depend on its order.
- The string hash seed, `math.random`'s seed and `table.sort`'s pivot are fixed.
- `math.fround(x)` is `x` as the nearest 32-bit float. A game that must match C code holding floats rounds with
  it at every operation; compiled code does that inline, without a call.
- The collector runs only in a step after a frame that allocated (what the game's code holds: the Lua stack growing
  back after a step is not counted, or one allocation would ask for a step every frame from then on). It is
  incremental by default; `-DCWL_GC_GEN=ON` or the debug request `lua_gc gen` makes it generational.

## License

MIT (see [LICENSE](LICENSE)). Dependencies keep their own licenses.
