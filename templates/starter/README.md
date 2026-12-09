# A Lua game on cartwheel

A template for games written in Lua on [cartwheel](https://github.com/monteslu/cartwheel-engine), the 3D game
engine, through [cartwheel-lua](https://github.com/monteslu/cartwheel-engine-lua): a prebuilt player that runs the
engine and your Lua (with a JIT) in a [wasmcart](https://github.com/wasmcart/wasmcart) cart. Nothing here needs a
compiler: Node.js 20 or later and a text editor make the game, and CI packages it for every platform.

The sample game: push a block around and collect three gems. It is here to be replaced.

Use it with GitHub's **Use this template** button, or copy this directory. Coding agents: read
[AGENTS.md](AGENTS.md) next.

## Quick start

```sh
nohup npx romdevtools > romdev.log 2>&1 &   # the romdev server the dev loop and the checks run the game on (Node 24+)
node scripts/cwl.mjs dev . --play           # the game on romdev; every save of a .lua file goes into it as it runs
node tests/check.mjs                        # the checks, on the release cart, on GL and WebGPU
node scripts/package.mjs linux-x64          # a package for one platform into out/release/ (or: all)
```

With the `cartwheel-lua` program installed (the program at the top of a cartwheel-lua release's archive for your
system), the same work, in a window:

```sh
cartwheel-lua run .              # play it in a window; every save of a .lua file goes into the running game
cartwheel-lua pack . --release   # build/<app>.wasc: the cart to give to people, for any wasmcart host
cartwheel-lua export .           # a native game folder for this system
cartwheel-lua dev .              # the dev loop on a romdev server (coding agents: AGENTS.md)
```

`scripts/cwl.mjs` downloads the cartwheel-lua release that `cartwheel-lua.lock` names the first time it runs (its
tools archive; the player carts and native players when they are first needed) into `.cartwheel-lua/` and a cache.

| File | What |
|---|---|
| `main.lua` | the game: `init()`, `fixed_update(dt)` (60 ticks a second), `render()` (the HUD) |
| `main.cwscene` | the world: nodes and their properties |
| `project.cwproj` | `app` (the name of the cart and the packages), `name`, `version`, `app_id`, the input map |
| `roots.txt` | what ships: every `.lua` file and the main scene (the packer follows what a scene refers to) |
| `art/` | the cart's pictures for launchers: icon, cover, screenshots, background, logo, title (its README lists them) |
| `cartwheel-lua.lock` | the cartwheel-lua release the game is built with |
| `scripts/cwl.mjs` | runs that release's tools: `pack`, `dev`, `export-native` |
| `scripts/package.mjs` | the release packages, as CI makes them |
| `tests/` | the checks: `check.mjs` (romdev), `launch.mjs` (Linux packages), `contents.mjs` (every package), `android-launch.mjs` (the APK on an emulator) |

The engine's calls are the table `cw` (`cw_node_get` in the engine's C documentation is `cw.node_get`); the API
reference is in the cartwheel-lua release (`cartwheel-lua-api-docs-<version>.zip`, or `docs/api/` in its
repository).

## Cart art

Launchers show the pictures a cart carries, and a cart without them is a blank tile. Before a release, fill `art/`
([art/README.md](art/README.md) lists the files and sizes; wasmcart's
[art guide](https://github.com/wasmcart/wasmcart/blob/main/docs/art.md) says what each is) and set `title`,
`description` and `author` in `project.cwproj`. Every pack carries them. Then:

```sh
node scripts/cwl.mjs pack . --release     # build/<app>.wasc
npx wasmcart check build/<app>.wasc      # what the cart still lacks
```

## Releases

Set `version` in `project.cwproj`, commit, then `./release.sh v0.1.0`: it tags the commit and pushes it. CI then
packs the cart once and packages that same cart for every platform, checks each package, and attaches them to the
GitHub release (`<app>` is `app` in `project.cwproj`):

| File | Platform |
|---|---|
| `<app>-<v>.wasc` | the game itself, for any wasmcart host: a browser, Node, the native players, RetroArch (WebGPU or GL, whichever the host has). Every package below carries this very file |
| `<app>-<v>-linux-x64.tar.gz`, `.AppImage` | Linux x64 (glibc 2.34 or newer, X11 or Wayland) |
| `<app>-<v>-linux-arm64.tar.gz`, `.AppImage` | Linux arm64 |
| `<app>-<v>-windows-x64.zip` | Windows 10 or later: start `<app>.bat` |
| `<app>-<v>-macos-arm64.zip` | macOS 11 or later, Apple silicon: signed ad hoc, not notarized (right-click, Open the first time) |
| `<app>-<v>-macos-x64.zip` | macOS 11 or later, Intel: the same |
| `<app>-<v>-android-arm64-debug.apk` | Android 13 or later (arm64): signed with a debug key, for sideloading |
| `SHA256SUMS.txt` | |

Each native package is the cart beside [wasmcart-native](https://github.com/wasmcart/wasmcart-native)'s player (on
Android, [wasmcart-android](https://github.com/wasmcart/wasmcart-android)'s), which runs it on V8 with the Lua JIT:
WebGPU (Vulkan, Metal or Direct3D 12) where the machine has it, else OpenGL ES 3.0. Saves go to the user's data
directory (`~/.local/share/<app_id>/`, `~/Library/Application Support/<app_id>/`) or beside the cart.

What CI proves before a release, on every push: the Linux packages start headless and draw the game on WebGPU and
GL (Mesa's software drivers); the APK installs and keeps running on an Android emulator; every package carries the
released cart byte for byte; the macOS apps are signed and their signatures verify. The macOS and Windows packages
are not started in CI (its machines for those have no GPU a player can draw with).

A store build: `node scripts/cwl.mjs export-native build/release/<app>.wasc --release --target android-arm64
--keystore <file> --keystore-alias <alias>` (passwords in `CWL_ANDROID_STORE_PASSWORD` and
`CWL_ANDROID_KEY_PASSWORD`); `CODESIGN_IDENTITY` signs the macOS apps with a Developer ID.

## Moving to a newer cartwheel-lua

Change `version` in `cartwheel-lua.lock` to the new release, then `node tests/check.mjs`. The tools, the players and
the native players all follow from that one line.
