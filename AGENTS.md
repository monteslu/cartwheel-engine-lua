# Making a Lua game with cartwheel-lua: notes for coding agents

You write the game in Lua against the cartwheel engine; a prebuilt player runs it. Nothing is compiled, and a
running game takes every save of a `.lua` file where it stands. This file is how to work on such a game without a
screen: through [romdev](https://www.npmjs.com/package/romdevtools), which runs the game headless on GL or WebGPU
and lets you step it, press its buttons, read its state and take its picture. The window that
`cartwheel-lua run` opens is for humans.

Everything below runs from a release's archive for your system (`cartwheel-lua-<version>-<system>`; the README's
Quick start). `cartwheel-lua` is the program at the top of that folder; `docs/api/README.md` beside it is the API
reference. In a checkout of this repository the same commands are `node tools/cartwheel-lua.mjs ...`.

## 1. Set up romdev

```sh
nohup npx romdevtools > romdev.log 2>&1 &     # Node 24 or later; listens on http://127.0.0.1:7331
```

Leave it running (an agent's shell may end its background jobs when a command ends: `nohup`, or a terminal of its
own, keeps it alive). If something already serves romdev on that port, use it and never start a second one.
`ROMDEV_URL` points the tools at another server. `cartwheel-lua dev` talks to romdev's HTTP route and needs no MCP
client; to drive romdev yourself as one: `claude mcp add --transport http romdev http://127.0.0.1:7331/mcp`.

## 2. The loop: edit, reload, look, check

```sh
cartwheel-lua new mygame                       # the starter template, named after the directory
touch requests.txt
nohup sh -c 'tail -f requests.txt | cartwheel-lua dev mygame --json' > dev.log 2>&1 &
```

`dev` packs the game onto the dev player, loads it in romdev and watches its `.lua` files. It reads requests one
a line on its standard input (here: whatever you append to `requests.txt`) and writes one JSON line per event to
`dev.log`:

| Request | What it does | Event |
|---|---|---|
| `step <n>` | run n frames (the game stands still between requests: it advances only when stepped) | `step` with the frame |
| `shot <file.png>` | save the frame on screen now | `shot` |
| `fields [prefix ...]` | the game's debug fields (`fields lua.` for the player's own) | `fields` |
| `cmd <debug request>` | a debug request (`cmd help` lists them) and its reply | `reply` |
| `push` | send every file again | `reload` |
| `quit` | stop, and end the romdev session | `exit` |

```sh
echo "step 120" >> requests.txt
echo "shot $PWD/a.png" >> requests.txt         # then look at a.png
```

Save `main.lua` and `dev.log` gets `{"event":"reload","files":["main.lua"],...}` within a second, or
`{"event":"error","error":"main.lua:12: ..."}` with the file and line. After an error the game keeps the code it had
and shows the error on screen until a save that works. The first event, `ready`, names the romdev session.

Work in small steps: one change, a reload, a picture, a look at the fields. Send ranges, never a request per frame:
`step 300` is one request, and romdev is shared.

### With romdev as an MCP client

The same, by hand: load the cart `cartwheel-lua pack mygame` wrote and drive it.

| Tool | Arguments | What |
|---|---|---|
| `loadMedia` | `{platform: 'wasmcart', path: '<abs>/mygame/build/mygame.wasc', wgpu: false}` (`true`: WebGPU) | load the cart; `deterministicSeed: 1` for runs that must repeat |
| `frame` | `{op: 'step', frames: 300}` | run frames |
| `input` | `{op: 'sequence', steps: [{input: {ports: [{right: true}]}, frames: 60}, {input: {ports: [{south: true}]}, frames: 2}]}` | hold buttons for frames, in turn, in one request (pad names: up down left right, south east west north, l r start select) |
| `frame` | `{op: 'screenshot', path: '<abs>/a.png'}` | the picture |
| `wasm` | `{op: 'debugState'}` | every debug field |
| `wasm` | `{op: 'command', text: 'lua_errors'}` | a debug request and its reply |

## 3. A game's layout

| File | What |
|---|---|
| `main.lua` | the game: the global functions `init()` (once), `fixed_update(dt)` (one tick, 60 a second: all game logic) and `render(alpha)` (one drawn frame: the HUD). Other `.lua` files are modules it `require`s |
| `main.cwscene` | the world: nodes and their properties (camera, lights, bodies, models) |
| `project.cwproj` | `name` (what people read), `app` (the cart's name), the input map (`input.<action> = key:..., pad:..., axis:...`), render size |
| `art/` | the cart's pictures for launchers, named by `art = art` in `project.cwproj` (section 9) |
| `roots.txt` | what ships: `main.lua`, every other `.lua` file, the main scene; the packer follows what a scene refers to |
| `build/` | what `pack` and `dev` write (not part of the game) |

## 4. The API

`docs/api/README.md` first: the shapes every call takes, then one page per engine header. In short:

- The engine's calls are the table `cw`, by their C names without the prefix: `cw_node_get` is `cw.node_get`,
  `CW_ALIGN_CENTER` is `cw.ALIGN_CENTER`.
- A node is a value with its properties by name: `node.visible = false`, `node.velocity = {0, 5, 0}`. Its
  properties are the engine's node types' (`cmd props <node path>` lists them).
- Vectors go in and out as plain numbers: `local x, y, z = cw.node3d_position(n)`,
  `cw.node3d_set_position(n, x, y, z)`. A C struct is a table of its fields; keep one and reuse it.
- Handles (sounds, fonts, resources) are integers; 0 is none.

## 5. State and reloads

A save runs every file again from the top. So:

- **`persist` is the one table that outlives a reload.** Keep the game's state there (or in nodes):

  ```lua
  local G = persist.game
  if not G then G = { score = 0 }; persist.game = G end
  ```

- A file's own locals start again: a tuning constant takes its new value the moment you save it.
- Nodes stay, with their properties, and so does everything the engine holds (scene, physics, sounds).
- Node types written in Lua (`cw.node_type`) keep their nodes and take the new functions.
- `on_reload()`, if the game defines it, runs after a reload; `init` does not run again.
- A callback handed to the engine before a reload is still the old function: call through `persist`
  (`function(...) return persist.game.on_hit(...) end`).

`docs/dev-loop.md` has the whole set of rules and the debug requests underneath.

## 6. Speed

- **No garbage in a tick.** No table constructors, closures or string building in `fixed_update` and `render`:
  look nodes up once, keep tables and reuse them, build a string only when its number changes. Check it:
  `fields lua.` gives `lua.frames` and `lua.alloc_frames` (frames in which the game allocated); step a few hundred
  frames of play and the second should stay where it was.
- **Engine work stays in engine calls.** Physics, ray casts, navigation, particles, instancing, animation and the
  game-tree search are the engine's, in C: call them, do not rewrite them in Lua. Lua is for the rules and the glue.
- `cmd lua_frames 300` gives the time in the game's hooks (median and 95th percentile).

## 7. Check a picture and a game state

- **The picture**: `shot <file.png>` (or MCP `frame` screenshot) and look at it. A downscaled view hides fine faults:
  crop at full size for edges and text. Stills cannot prove a game plays: press through it with ranges of input and
  look again.
- **The state**: publish what the game knows as debug fields, the same values the HUD draws, and read them with
  `fields game.` (`docs/api/debug.md`):

  ```lua
  G.f_found = G.f_found or cw.debug_field("game.found", "i32")   -- once (kept in persist)
  cw.debug_set(G.f_found, G.found)                                -- in fixed_update
  ```

  A check is: input for N frames, then one read of the fields it should have changed.
- **Errors**: `cmd lua_errors` (the count and the last one), and the `error` events in `dev.log`.

The game must also be playable: someone new finishes the first level from what the screen shows; every screen
plays on a pad alone; prompts name actions (`{ui_accept}`), never buttons; nothing flashes more than three times a
second; the camera never shakes (a hit rumbles the pad); text contrasts with what is behind it at 4.5:1 or more.

## 8. Pack and export

```sh
cartwheel-lua pack mygame --release    # mygame/build/mygame.wasc: the cart to ship, for any wasmcart host
cartwheel-lua export mygame            # a native game folder for this system (--target all: every system)
```

A `.wasc` runs in any wasmcart host: a browser, Node, the native players, RetroArch. `cartwheel-lua help <command>`
gives each command's options.

## 9. Cart art (launchers)

A cart carries its own pictures, and launchers (play.wasmcart.org, ES-DE, RetroArch, a player's library) show them
before the game runs. A cart without them is a blank tile: a game is not done until its cart has them, with a
`title`, a `description` and an `author`. In `project.cwproj`:

```
art = art
title = "Sunlit Isles"
description = "Sail, trade and fight across a sunlit archipelago."
author = "Your Name"
```

`art` is a directory relative to the game. `cartwheel-lua pack` (and `dev` and `export`, which pack) puts its pictures
under `art/` in the `.wasc` and writes the manifest's `art`, `title`, `description` and `author`. The pictures sit
outside the assets: the game never loads them. A game made from `templates/starter` has the key set and an `art/`
holding a README of what to make:

| file in `art/` | shape | size |
|---|---|---|
| `icon.png` | square, no text, the subject in the centre 80% circle | 512 x 512 (256 at least) |
| `cover.png` or `.jpg` | portrait 2:3, the game's name on it, large | 600 x 900 or more |
| `screenshot-1.png` ... (3 to 6) | real play | 1920 x 1080 |
| `background.jpg` | 16:9 key art, no text, a calm area for the logo | 1920 x 1080 |
| `logo.png` | the game's name, transparent, wider than tall | 1280 wide or more |
| `title.png` | the title screen as the game shows it | 1920 x 1080 |

- Screenshots and the title screen are frames of the running game, never mock-ups: romdev's `frame` `{op: 'screenshot', path: '<abs>/art/screenshot-1.png'}` (section 2), at 1920 x 1080 (`loadMedia` with `preferredSize: {width: 1920, height: 1080}`). Pick moments of real
  play, with no debug text.
- Label each screenshot in `art/art.json` (`{"screenshots":[{"path":"screenshot-1.png","label":"..."}]}`); with an
  `art.json`, name every file in it (it replaces the lookup by file name).
- Icon, cover, background and logo are drawn or rendered from the game's own models, palette and font.
- Never commit a placeholder into `art/`: whatever is there ships. A file that is not a PNG or JPEG stops the pack.

```sh
cartwheel-lua pack mygame --release
npx wasmcart check mygame/build/mygame.wasc    # what the cart lacks; --strict exits 1
```

It is done when that prints no `[ ]` or `[!]` line and you have looked at the cover (the name on it) and the background
(no text). What each picture is for: wasmcart's [art guide](https://github.com/wasmcart/wasmcart/blob/main/docs/art.md).
