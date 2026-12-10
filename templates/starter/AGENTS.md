# Making a game from this template

This repository is a cartwheel game written in Lua: `.lua` files and scenes packed onto cartwheel-lua's prebuilt
player, shipped as one `.wasc` cart (GL and WebGPU) and as native packages for Linux, Windows, macOS and Android.
There is no compiler anywhere: you edit Lua and scenes, and the running game takes each save. The sample game is
here to be replaced. Read this file before writing code. (`CLAUDE.md` points here.)

## 0. Develop through romdev first

romdev is the server every run, screenshot and check goes through. Start it before anything else and leave it
running:

```sh
nohup npx romdevtools > romdev.log 2>&1 &   # Node 24+; listens on http://127.0.0.1:7331
```

If something already serves romdev on that port, use it; never start a second one. An agent's shell may end its
background jobs when a command ends: `nohup`, or a terminal of its own, keeps it alive. To drive it yourself as an MCP
client: `claude mcp add --transport http romdev http://127.0.0.1:7331/mcp`; the scripts here talk to its HTTP route
and need no MCP client.

Do not look at the game any other way while you develop: not a native window, not a browser. romdev runs the cart
headless, the same on every machine, on GL or WebGPU, and gives you its debug fields and pictures.

## 1. The loop

| Step | Command | What it does |
|---|---|---|
| run | `node scripts/cwl.mjs dev . --play` | packs the game onto the dev player and runs it on romdev; every save of a `.lua` file goes into the running game within a second, where it was (`persist` and the nodes stay). A file that fails shows its error with file and line, and the game keeps the code it had |
| look | `node scripts/cwl.mjs dev . --shots out/shots` (or type `shot out/a.png` into a running dev loop) | a picture after every reload |
| check | `node tests/check.mjs` | the release cart, through romdev, on GL and WebGPU, with its control (section 3) |
| one backend | `node tests/check.mjs --gpu gl` | while you work on one thing; both before you call it done |
| package | `node scripts/package.mjs <target> \| all` | the release packages into `out/release/` (CI makes them on a tag) |

A running dev loop reads requests on stdin, one a line: `step <n>`, `shot <file>`, `cmd <debug request>`, `push`,
`quit`. Through romdev as an MCP client you can also load a cart yourself (`loadMedia` with `platform: 'wasmcart'`,
`frame`, `input`, `wasm({op:'debugState'})`, `wasm({op:'command', text:'help'})`). Send ranges: one `frame` step or
`input` sequence of many frames, then read once. Never a request per frame: romdev is shared.

Work in small steps. After each one: save, look, check. A change is done when `node tests/check.mjs` is green on GL
and WebGPU **and** you have looked at the pictures and they show what you meant. Stills cannot prove a game plays
well: play the moment that matters as an input sequence and read the debug fields it changes.

## 2. Writing the game

- `main.lua` has `init()` (once), `fixed_update(dt)` (every tick, 60 a second: all game logic) and `render()` (the
  HUD). The engine is the table `cw`; its reference is the cartwheel-lua release's API docs.
- **State lives in `persist` and in nodes.** A save runs the file again from the top; only `persist` and the scene's
  nodes survive it.
- **No garbage in a tick.** Look nodes up once, keep tables and reuse them, build a string only when its number
  changes. Vectors are plain numbers (`x, y, z`).
- **Engine work stays in the engine.** Physics, animation, particles and culling are engine calls. Lua decides; it
  never loops over thousands of objects a frame.
- **Publish what the checks read** with `cw.debug_field` in `init()` and `cw.debug_set` each tick, from the same
  values the HUD and the world show (`game.found` and `game.x_cm` here).
- New files: list every `.lua` file and the main scene in `roots.txt` (the packer follows what a scene refers to:
  models, textures, other scenes).

## 3. The rules a game must meet

- **A newcomer can finish level 1** from what the screen shows: where to go and what to press, at the moment it is
  needed.
- **Every screen plays on a pad alone.** Bind movement to the d-pad and the stick, everything else to a button.
  Keys are a fallback.
- **Prompts never name a button.** Name the action and let the engine draw the glyph for each player's device:
  `cw.prompt_text(font, "{ui_accept} play again", ...)`. Never "press A" or "space".
- **Nothing floats.** Every prop and character stands on something.
- **No strobe and no screen shake.** Flashes swell and fade over a tenth of a second or more; nothing flashes more
  than three times a second. A hit is felt in the pad (`cw.input_rumble`), never as a shaking camera.
- **Readable text.** Body text at least 2.4% of the screen height; size it from `cw.r2d_canvas_size()`.
- **Determinism.** The simulation runs in `fixed_update` from the input and the engine's random numbers, never the
  wall clock. GL and WebGPU reach the same state (the checks compare them).

## 4. The checks

`node tests/check.mjs` packs the cart a release ships (`build/release/<app>.wasc`, the same file CI attaches as
`<app>-<version>.wasc`) and runs it through romdev on GL and on WebGPU:

| Check | What fails it |
|---|---|
| starts and draws | a Lua error, a draw state without a program or not drawn, a program that failed to build |
| the pad plays | the d-pad held right for a second does not move `game.x_cm` 2 m |
| a real picture | fewer than 100 colours, or less than half the picture lit |
| GL against WebGPU | a different state, or more than 2% of the pixels differing |
| control | the same checks on a copy whose `main.lua` ends in an error must fail; if they pass, the check is reported as a failure |

When you replace the sample, change what `play()` in `tests/check.mjs` drives and reads to your game's own first
moment (its fields, its goal), and keep a control that must fail. The GL against WebGPU line compares the game's own
fields by name; if you compare more of the debug state, leave out what says which device drew rather than what the
game did: the `host.*` and `cw.gpu.*` fields (with a `Terrain3D`, `host.terrain.bc7_device`: GL and WebGPU compress
the terrain's layers on different devices).

CI (`.github/workflows/ci.yml`) cannot run romdev (no GPU); it packages the cart for every platform, starts the
Linux packages headless on Mesa's software drivers (`tests/launch.mjs`), checks every package carries the released
cart (`tests/contents.mjs`), and installs the APK on an emulator (`tests/android-launch.mjs`: still running 30 s on, cart
loaded, and a native crash fails with its tombstone printed). Run `node tests/check.mjs` before you push.

## 5. Cart art (launchers)

The cart carries its own pictures, and launchers (play.wasmcart.org, ES-DE, RetroArch, a player's library) show them
before the game runs. A cart without them is a blank tile: the game is not done until its cart has them, with a
`title`, a `description` and an `author`.

`project.cwproj` has `art = art`: every pack (the dev loop's, the checks', a release's) puts the pictures in `art/`
under `art/` in the `.wasc` and writes the manifest's `art`, with `title`, `description` and `author` from the same
file (set all three; `name` is not the title). The pictures sit outside the assets: the game never loads them.
`art/` ships with a README only. Make:

| file in `art/` | shape | size |
|---|---|---|
| `icon.png` | square, no text, the subject in the centre 80% circle | 512 x 512 (256 at least) |
| `cover.png` or `.jpg` | portrait 2:3, the game's name on it, large | 600 x 900 or more |
| `screenshot-1.png` ... (3 to 6) | real play | 1920 x 1080 |
| `background.jpg` | 16:9 key art, no text, a calm area for the logo | 1920 x 1080 |
| `logo.png` | the game's name, transparent, wider than tall | 1280 wide or more |
| `title.png` | the title screen as the game shows it | 1920 x 1080 |

- Screenshots and the title screen are frames of the running game, never mock-ups: romdev's `frame` `{op: 'screenshot', path: '<abs>/art/screenshot-1.png'}`, or `shot <file>` typed into a running dev loop. Take them at 1920 x 1080 (`loadMedia` with `preferredSize: {width: 1920, height: 1080}`). Pick moments of real
  play, with no debug text.
- Label each screenshot in `art/art.json` (`{"screenshots":[{"path":"screenshot-1.png","label":"..."}]}`); with an
  `art.json`, name every file in it (it replaces the lookup by file name).
- Icon, cover, background and logo are drawn or rendered from the game's own models, palette and font.
- Never commit a placeholder into `art/`: whatever is there ships. A file that is not a PNG or JPEG stops the pack.

Check the cart a release ships, then look at the cover (the name on it) and the background (no text) yourself:

```sh
node scripts/cwl.mjs pack . --release     # build/<app>.wasc
npx wasmcart check build/<app>.wasc      # what the cart lacks (art, title, description, author); --strict exits 1
```

It is done when that prints no `[ ]` or `[!]` line. What each picture is for: wasmcart's
[art guide](https://github.com/wasmcart/wasmcart/blob/main/docs/art.md).

## 6. Releases

Set `version` in `project.cwproj`, commit, `./release.sh v<version>`. CI attaches the cart and the packages to the
GitHub release (README, "Releases"). To take a newer cartwheel-lua, change `cartwheel-lua.lock` and run the checks.
