# Packing, the player's programs, native programs and releases

## Pack a game

```sh
node tools/pack.mjs <game dir>             # build/<app>.wasc on the dev player
node tools/pack.mjs <game dir> --release   # the cart to ship: the release player, Lua as bytecode
```

A game's directory holds:

| File | What |
|---|---|
| `project.cwproj` | the game's settings: `app` (the cart's name), `name`, `version`, `main_scene`, the input map (`input.<action> = ...`), `render.*`, and for launchers `title`, `description`, `author`, `art = <directory>` |
| `roots.txt` | what ships, one path a line: `main.lua`, every other `.lua` file, the main scene. The packer follows what a scene refers to (models, textures, other scenes), so those need no line |
| `main.lua` | the game: `init()`, `fixed_update(dt)`, `render()` |
| `main.cwscene` | the world the project's `main_scene` names |

`pack.mjs` needs Node 20 or later and nothing else. It works in three steps:

1. With `--release`, each `.lua` file is compiled to bytecode by the player's own Lua (`tools/luac.wasm`, a
   WebAssembly program Node runs), so the game starts without parsing. Line numbers stay: an error still names its
   file and line.
2. The engine's asset packer, `cwpack`, imports what `roots.txt` reaches. It is a program the engine release ships
   for Linux x64 and arm64, macOS on Apple silicon and Windows x64; the tool takes it from the engine SDK for the
   machine it runs on (downloaded once into a cache and checked against the SHA-256 in `scripts/deps.lock`). Imports
   are cached in `.cwcache/` beside `roots.txt`.
3. The cart is written here, in Node: `manifest.json` (name, version, controls, description, art, as the engine's
   own build writes them from `project.cwproj`), the player's `cart.wasm` copied as it is, the assets and their
   list. The same game gives the same archive, byte for byte, whenever and wherever it is packed.

`tests/pack.mjs` holds the tool to the engine's own packing: for Lantern Trail it writes the same 34 files with the
same bytes.

Options: `-o <file>`, `--roots <file>` (a variant of the game with another list), `--name`, `--version`,
`--player <player.wasc>` (another player than the default), `--cwpack <file>`, `--no-bytecode`, `--json`.

Where the player comes from: in a checkout, `./build.sh` leaves `build/player/player-dev.wasc` (and
`RELEASE=1 BUILD=build-rel ./build.sh` the release one); a released tools archive downloads its release's players
once, checked against the SHA-256 in its `release.json`. `CWL_PLAYER` or `--player` names one outright, and
`CWL_CACHE` moves the cache (default `~/.cache/cartwheel-lua`, `~/Library/Caches/cartwheel-lua`,
`%LOCALAPPDATA%\cartwheel-lua\cache`).

## The player's programs

three.c draws each material with the program three.js r187 generates for its state: the material's kind and
features, how many lights of each kind, the engine's shading parts. A C game lists the states it draws and compiles
the generated programs in. A Lua game has no compile step, so the player brings the programs:

- **Tables.** The player links every program table the engine release ships beside its samples, templates,
  tutorial and game, and the starter game's: 1,152 states in this release, merged at start (`player/programs.c`).
  A state in them costs nothing.
- **The runtime builder.** A state no table has is built the first time it is drawn: three.js itself runs in an
  embedded QuickJS and writes the same program the tables would hold, with the engine's own shading parts
  (`patches/three.c`). On the test machine a build takes 140 to 360 ms; it happens once a run for each state, mostly
  under the loading screen, since the engine draws the scene once while it warms up.

What a game built: the debug fields `lua.programs_built` and `lua.programs_built_states` (and
`host.lua.programs_build_log` with the time of each), and a line in the log for each build. Glow Yard, for
instance, builds 7 states in about 1.5 s at its start; Lantern Trail builds none.

Not covered: shading written by a game as its own TSL module (the engine's `# extend:` surfaces) needs the
engine's offline tools, as in a C game.

Builds for testing: `-DCWL_PLAYER_TABLES=OFF` makes a player with the builder alone (every program built at run
time; its pictures of Lantern Trail are the table player's, byte for byte), `-DCWL_BUILDER=OFF` one with the
tables alone, `-DCWL_FULL_PLAYER=OFF` a player linked for one game with that game's own table, as a C game.

## A native program

```sh
node tools/export-native.mjs <game.wasc or game dir> [--target linux-x86_64] [--zip]
node tools/export-native.mjs <game.wasc or game dir> --release [--target <t>,...] [--version <v>] [--project <dir>]
```

A native program of a Lua game is its cart inside wasmcart-native's player: the same cart, the same Lua and JIT
on V8, in a window. Measured on the whole game, that is as fast as or faster than a player compiled natively with
plain Lua. Nothing is compiled, so any desktop target can be made on any machine: `linux-x86_64`, `linux-aarch64`,
`macos-aarch64`, `macos-x86_64`, `windows-x86_64` (the targets wasmcart-native releases a player for;
`scripts/deps.lock` pins the release, 0.17.1, and each archive's SHA-256), or their release names `linux-x64`,
`linux-arm64`, `macos-arm64`, `macos-x64`, `windows-x64`. Without `--release`, `--target all` is the five.

Without `--release` the export is a folder: the player (`wasmcart-run`), its `wgpu/` directory, `<name>.wasc`, a
launcher (`<name>`, `<name>.command` on macOS, `<name>.bat` on Windows) and a `README.txt`. `--zip` also
writes a `.zip` of it.

With wasmcart-native 0.17.1, the pinned release, the game runs on WebGPU (Vulkan on Linux, Metal on macOS,
Direct3D 12 on Windows) or on OpenGL ES (`WASMCART_NO_WGPU=1`), and takes the dev loop's requests while it runs
(`--debug-file`: `cartwheel-lua run`). Both backends drew the starter game right on Linux (a pool run of the
linux-x64 archive); the macOS and Windows players are run only by CI's systems job (`.github/workflows/systems.yml`).

### Release packages

`--release` writes what a game's GitHub release attaches, named as the C starter's releases name them (`<app>` the
cart's name, `<v>` `--version` or the cart's); `all`, the default, is every row:

| Target | Files | Made with |
|---|---|---|
| `wasc` | `<app>-<v>.wasc` | the cart itself: any wasmcart host (a browser, Node, the native players, RetroArch) |
| `linux-x64`, `linux-arm64` | `<app>-<v>-linux-x64.tar.gz`, `.AppImage` | Node; the AppImage also needs `mksquashfs` (squashfs-tools) and takes the AppImage runtime pinned in `scripts/deps.lock` (`--no-appimage` skips it) |
| `windows-x64` | `<app>-<v>-windows-x64.zip` | Node |
| `macos-arm64`, `macos-x64` | `<app>-<v>-macos-arm64.zip` | Node; signed ad hoc with `codesign` when made on a Mac (`--sign required` fails elsewhere, `CODESIGN_IDENTITY` names a Developer ID) |
| `android-arm64` | `<app>-<v>-android-arm64-debug.apk` | the Android player kit, the Android SDK's build tools (aapt2, zipalign, apksigner) and a JDK; no NDK, no Gradle |

Every package carries the cart byte for byte. What is in them:

- **Linux**: the folder above in a `.tar.gz`, with a `.desktop` entry (and the icon from the project's `art`).
  The AppImage is the AppImage runtime and a squashfs of an AppDir whose `AppRun` starts the player on the cart.
  An AppImage is read-only and the player saves beside the cart, so `AppRun` runs the cart through a link in
  `$XDG_DATA_HOME/<app_id>/` (`~/.local/share`), and the save lands there.
- **Windows**: the folder above. The player is a console program, so a console window opens beside the game's.
- **macOS**: `<Title>.app`: `Contents/MacOS/<app>` is a launcher that runs `Contents/Resources/player/wasmcart-run`
  (with its libraries and `wgpu/` beside it, as wasmcart-native ships them) on `Contents/Resources/<app>.wasc`
  through a link in `~/Library/Application Support/<app_id>/` (saves land there, and the signed bundle is never
  written to). On a Mac every Mach-O file is signed, then the bundle, `codesign --verify --deep --strict` checks it,
  and `ditto` zips it (keeping the launcher's signature). Not notarized: the README inside says how to open it.
- **Android**: `aapt2` links the kit's manifest (the game's `app_id`, version and name; the player's "open a
  .wasc" entries taken out, since a game is not a player) and resources (the project's icon, else the kit's); the
  kit's `classes.dex` and libraries and the cart are added (stored), `zipalign` aligns the libraries to 16 KB pages,
  `apksigner` signs it with Android's debug key (`~/.android/debug.keystore`, else one made once in the cache) or
  with `--keystore <file> --keystore-alias <alias>` (passwords in `CWL_ANDROID_STORE_PASSWORD`,
  `CWL_ANDROID_KEY_PASSWORD`) for a store. Android 13 or later (libnode's floor), arm64.

`--project <dir>` gives `app_id` and the title (`title`, else `name`, in `project.cwproj`); a game directory as the
input is its own project. `--json` prints one line a target.

### The Android player kit

`scripts/android-player.sh` builds wasmcart-android once, with its own Gradle and NDK build, on the sources
`scripts/deps.lock` pins (`android:*`: wasmcart-android, wasmcart-native at the release the desktop players are,
SDL, libnode) and `patches/wasmcart-android`, and keeps what a game's APK needs in `build/android/kit`: the merged
manifest, `classes.dex`, `lib/arm64-v8a/libmain.so` (the player: SDL, wasmcart-native's host, V8) and
`libSDL2.so`, the default icon, the licenses, `kit.json`. The release attaches it as
`cartwheel-lua-android-<v>.zip`, and a released tools archive downloads it (its `release.json` names it);
`--android-kit` or `CWL_ANDROID_KIT` names another.
## A system's archive

A release has an archive for each system (`cartwheel-lua-<version>-<system>`: linux-x64, linux-arm64, macos-arm64,
macos-x64, windows-x64) with everything a game maker needs and nothing to install: the `cartwheel-lua` command
(Node, pinned in `scripts/deps.lock`, built into one program with `tools/sea-main.cjs` as its entry point, which
runs the tools beside it), both player carts (`player/`), the engine's asset packer for the system (`engine/`),
wasmcart-native's player for it (`native/`), `tools/luac.wasm`, the starter template, the docs and `AGENTS.md`.
The tools look there before the cache, so nothing is downloaded until `export` makes a folder for another system.
`node scripts/release.mjs system --tag <tag> --system <system> --from dist` builds one, on that system (a macOS
program must be signed again after its entry point goes in). The engine ships no SDK for Intel Macs, so that
archive's packer is built from the pinned engine source (`scripts/build-cwpack.sh`, `cmake/cwpack/`); built so on
Linux it packs Lantern Trail, Pirates, Glow Yard and the template byte for byte as the SDK's packer does.

## Versions and releases

A version is the engine release it is built on and an iteration: `0.117.8-1`, `0.117.8-2`, and so on. A new engine
release starts again at `-1`. Semver tools read `-1` as a pre-release, so `^0.117.8` does not match it: pin the
exact tag.

A release is a tag `v<engine>-<n>` on a commit whose `CHANGELOG.md` has that version's section. The release
workflow refuses a tag whose engine part is not the engine `scripts/deps.lock` pins, builds both players, runs
the static checks, and attaches:

| File | What |
|---|---|
| `cartwheel-lua-tools-<v>.zip` | the tools, the starter template, the docs, the pins, `release.json` |
| `cartwheel-lua-player-<v>.wasc`, `cartwheel-lua-player-<v>-dev.wasc` | the player, release and dev |
| `lanterntrail-<v>.wasc`, `glowyard-<v>.wasc` | the example games |
| `cartwheel-lua-android-<v>.zip` | the Android player kit (above) |
| `cartwheel-lua-api-docs-<v>.zip` | the Lua API reference |
| `SHA256SUMS.txt` | |

`node scripts/release.mjs check --tag <tag>` says whether a tag would be accepted; `assets` and `notes` make what
the workflow attaches.

Moving to another engine release: change every engine pin in `scripts/deps.lock` (the SDKs, the API data, the
engine source the tables come from, and three.c's if the engine moved it), run `./build.sh`, then the steps under
"The bindings" in the README. The next tag is `v<new engine>-1`.
