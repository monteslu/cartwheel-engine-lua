# Changelog

Each release is built on one cartwheel engine release and carries its version plus an iteration number:
`0.117.8-1` is the first release on engine 0.117.8.

## 0.126.3-1

Built on cartwheel engine 0.126.3 (three.c 0.187.67, Lua 5.4.7 with the lua-wasm-jit runtime JIT).

- Moves to engine 0.126.3. Lua games get what the engine releases since 0.121.0 bring: less main-thread work a
  frame (terrain scatter posed while followers update, animation tracks sampled from the last key, kept morph
  lists, bone matrices recomputed only for bones that moved), a cheaper velocity pass on WebGPU, a loading screen
  that never stands still, and Auto as the graphics default: a game that names no quality starts on Auto at High,
  and the engine measures it every frame by itself.
- New in `cw`: `cw.quality_forget` (drop a saved graphics choice and go back to the host's preset, else Auto).
  2,920 of the engine's 2,984 public functions are bound.
- The fields that say which device drew (`host.terrain.bc7_device`, `cw.gpu.pass_builds`) are no longer compared
  between GL and WebGPU by the engine's gates, so Lantern Trail's gates no longer leave fields out by name.
- The starter template packs launcher art from `art/`, and its emulator job fails with the crash printed when the
  game's process dies.

## 0.121.0-1

Built on cartwheel engine 0.121.0 (three.c 0.187.66, Lua 5.4.7 with the lua-wasm-jit runtime JIT).

- One download for each system: `cartwheel-lua-<version>-<system>` (linux-x64, linux-arm64, macos-arm64,
  macos-x64, windows-x64) holds the `cartwheel-lua` command, the native player, the asset packer, both player
  carts, the starter template and the docs. Unpack it and run `cartwheel-lua new mygame`; nothing else to install.
- `cartwheel-lua`: `new`, `run` (the game in a window; every save of a .lua file goes into the running game),
  `pack` (the .wasc, for any wasmcart host), `export`, `dev` (the dev loop on romdev), `--version`, `help`.
- A game's release for every platform with no compiler: `cartwheel-lua export --release` writes `<app>-<v>.wasc`,
  Linux `.tar.gz` and `.AppImage` (x64, arm64), the Windows zip, macOS `.app` zips (arm64, x64; signed ad hoc on a
  Mac) and the Android APK, from one packed cart.
- The Android player kit, `cartwheel-lua-android-<v>.zip`: a game's APK is made from it with the Android SDK's build
  tools and a JDK. It needs Android 13 or later.
- The starter template is a whole game repository: a CI workflow that packages every platform from one cart and
  attaches them to a tag's release, checks through romdev, and a check of every package's contents.
- AGENTS.md: making a game with a coding agent through romdev.
- wasmcart-native 0.17.1: native games draw correctly on OpenGL, run on a clean machine (Linux with glibc 2.34 or
  newer and system GL, macOS without Homebrew, Windows without a console window), and the dev loop can drive them.
- Moves to engine 0.121.0: less main-thread work a frame, terrain layers drawn block-compressed where the device
  samples BC7, and the shadowless clustered-light programs. New in `cw`: `cw.node3d_object_touched`, three.c's
  compressed array textures and format queries, and the cull-ahead calls. 2,919 of the engine's 2,983 public
  functions are bound; `cw_parallel_each` is not, since Lua runs on the main thread only.
- Packing on Windows twice into the same game (dev then release) works; the dev loop on Linux sees every save,
  including editors that save by replacing the file.
- Every release checks that each system's archive and package is there with its hash before it publishes, and
  that the template pins that very release.

## 0.117.8-5

Built on cartwheel engine 0.117.8 (three.c 0.187.59, Lua 5.4.7 with the lua-wasm-jit runtime JIT).

- A computer player in Lua thinks about three times faster. The engine's game-tree search calls rules written in
  Lua directly (16 ns a call where it was 45), and a rule set can keep its state in Lua tables. Tramontane's Hard
  seat now thinks in a 5.1 ms frame where it took 12.4 (C: 3.7), with no thinking frame over 8.33 ms.
- The JIT compiles bit operations, shifts and counting loops inline, and compiles at most three modules a frame,
  so the functions a game calls every frame no longer all compile in the same frame (that frame took 10 to 13 ms).
  A function that is very hot within one frame is still compiled at once.
- A frame that only grows the Lua stack back no longer counts as allocating, so the collector stays idle when a
  game makes no garbage. Tramontane makes none in a person's turn.
- New debug fields: the time spent compiling and the longest single compile.

## 0.117.8-4

Built on cartwheel engine 0.117.8 (three.c 0.187.59, Lua 5.4.7 with the lua-wasm-jit runtime JIT).

- Pirates, an action game of ships, cannonballs, wind and islands, ported from C to Lua (`examples/pirates`), with
  its C source beside it (`examples/pirates-c`). The two builds give the same game state at every frame checked,
  with the JIT on or off, and CI builds and checks both. Released as `pirates-0.117.8-4.wasc`.
- The player gains an `update(dt)` hook (as a C game's fixed update), `cw.getenv`, `cw.app_save_i32`,
  `cw.t3_mesh_set_material`, and single-precision `cw.sinf`, `cw.cosf`, `cw.acosf` and `cw.expf` for games that
  must match C bit for bit.

## 0.117.8-3

Built on cartwheel engine 0.117.8 (three.c 0.187.59, Lua 5.4.7 with the lua-wasm-jit runtime JIT).

- Tramontane, a board game against computer seats, ported from C to Lua (`examples/tramontane`), with its C source
  beside it (`examples/tramontane-c`). The two builds give the same game state and the same pictures, and CI
  builds and checks both. Released as `tramontane-0.117.8-3.wasc`.
- Known: while a Hard computer seat thinks, the Lua build's frame is about four times the C build's. The
  engine's game-tree search calls into Lua tens of thousands of times a frame; a later release reduces that.
- The player gains `cw.poke`, `cw.buffer`, `cw.hash32_at`, 64-bit `cw.peek`, and text and table debug cells.
- A callback with an array parameter is now bound (the search's `evaluate` callback was missing before).

## 0.117.8-2

Built on cartwheel engine 0.117.8 (three.c 0.187.59, Lua 5.4.7 with the lua-wasm-jit runtime JIT).

- Packing on Windows works: `tools/pack.mjs` hands the engine's asset packer forward-slash paths. Before, every file
  in a game was reported as not found when packed on Windows.
- CI packs the starter and Glow Yard on Linux x64 and arm64, macOS and Windows, and holds each cart to the same
  SHA-256.

## 0.117.8-1

Built on cartwheel engine 0.117.8 (three.c 0.187.59, Lua 5.4.7 with the lua-wasm-jit runtime JIT).

The first release: write a cartwheel game in Lua, with no compiler anywhere.

- A prebuilt player. One cart holds the engine, Lua with its runtime JIT, and the whole engine API as the
  table `cw` (2,912 of the engine's and three.c's 2,974 public functions). A game is `.lua` files, a scene and
  its assets.
- Pack a game with Node alone: `node tools/pack.mjs <game dir>` puts the game's files onto the player and writes
  a `.wasc`. It runs the same on Linux, macOS and Windows. `--release` packs the Lua as bytecode onto the
  optimized player.
- Every material draws without a build step. The player carries the programs of every sample, template and game
  the engine release ships (1,152 draw states), and makes the program for any other material or light
  combination the first time it is drawn (a fraction of a second each, once a run).
- The dev loop: `node tools/dev.mjs <game dir>` runs the game and takes every save of its `.lua` files while it
  runs, keeping the game where it was. A Lua error shows on screen with its file and line, and the game goes on
  with the code it had.
- Native programs: `node tools/export-native.mjs <game>` makes a folder with the game and wasmcart-native's
  player for Linux, macOS or Windows, from any of them. With wasmcart-native 0.16.0 the game needs a GPU with
  Vulkan, Metal or Direct3D 12 (its OpenGL path draws this engine release wrong).
- A starter template (`templates/starter`) and two example games: Lantern Trail, the engine's starter game in
  Lua, and Glow Yard, a small game of one Lua file and one scene file.
- The same run every time, on every host: Lua's memory has its own arena, hashes and random numbers are seeded,
  and `math.fround` gives 32-bit float arithmetic that compiled code does inline.
- The Lua API reference, generated from the engine's own header comments (`docs/api`).
