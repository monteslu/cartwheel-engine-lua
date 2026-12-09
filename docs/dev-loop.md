# The dev loop

Run the game, edit its `.lua` files, and the running game takes each save where it stands: no build, no restart.

```sh
node tools/dev.mjs mygame                              # the game on romdev, its files watched
node tools/dev.mjs mygame --host native --player <wasmcart-run>     # or in a window
```

`dev.mjs` packs the game onto the dev player (`tools/pack.mjs`: no compiler; a game this repository's own build
made a cart for, such as `examples/lanterntrail` after `./build.sh`, runs that cart), starts it on a host, watches
the `.lua` files the cart packs, and sends every save into the running cart. It prints one line per save: `reloaded main.lua in 240 ms`, or the error. With
`--json` the lines are events for a script; `--shots <dir>` saves the first frame after each reload.

| Host | What runs | Measured, save to the new frame on screen |
|---|---|---|
| `--host romdev` (default) | the cart in the [romdev](https://github.com/monteslu/romdev) server at `ROMDEV_URL`. The cart advances when stepped: `--play` steps it in real time, without it the game stands still between saves (what a check wants) | about 0.3 s (0.28 to 0.51 s over 20 saves, GL and WebGPU; most of it is romdev drawing the frame and saving its picture) |
| `--host native` | the same cart in [wasmcart-native](https://github.com/wasmcart/wasmcart-native) (`wasmcart-run`), in a window or `--headless` | under 0.1 s (0.07 to 0.08 s over 10 saves, GL and WebGPU, 0.02 s of it waiting for the save to settle) |

An agent or a script drives the same session: `dev.mjs` reads `step <n>`, `shot <file>`, `cmd <debug request>`,
`fields [prefix ...]`, `push` and `quit` on stdin, and on romdev it prints the session name to send requests under.

The native host needs a `wasmcart-run` that can take requests while it runs (`--debug-file`): wasmcart-native
0.17.0 and later, the release `scripts/deps.lock` pins. `cartwheel-lua run <dir>` is this loop on the native host
with the player a system's archive carries (`--gl`, `--headless`); `cartwheel-lua dev <dir>` is it on romdev.
`scripts/native-player.sh <wasmcart-native checkout>` builds a player from source with `patches/wasmcart-native`.

## What a reload does

Every file runs again from the top: `main.lua`, and each module as `main.lua` requires it. So:

- **`persist` stays.** It is the one table that outlives a reload. Keep the game's state in it (or in nodes):

  ```lua
  local S = persist.game
  if not S then
    S = { score = 0, player = nil }   -- first run only
    persist.game = S
  end
  ```

- **A file's own locals start again.** `local speed = 5.5` is the new code's value the moment you save it. A
  local that holds state (`local score = 0`) starts again too: that is what `persist` is for.
- **Nodes stay**, with their properties, and so does everything the engine holds (the scene, physics, sounds).
- **Node types follow the new code.** A type written in Lua keeps its nodes and takes the new functions:

  ```lua
  cw.node_type("Bobber", "Node3D", {
    ready = function(self) self.t = 0 end,              -- self: a table per node, self.node the node
    fixed_update = function(self, dt) self.t = self.t + dt end,
  })
  ```

  `self` is kept across the reload, so a node carries on from where it was, under the new `fixed_update`.
- **`on_reload()`**, a global function if the game defines one, runs after the files (not at the first start).
- The global hooks `init`, `fixed_update` and `render` are taken again. `init` does not run again.

Functions handed to the engine before the reload (a signal's callback, the shell's `start`) are still the old
ones until the game hands over new ones. Call through `persist` to follow reloads:
`cw.connect(node, "body_entered", function(...) return persist.game.on_enter(...) end)`.

## Errors

A reload is all or nothing. Nothing an error touches stops the game:

- **A file does not compile**: nothing is run. The old code keeps running.
- **A file fails while it runs again** (an error at the top of a file, or in `on_reload`): the globals, modules,
  hooks and node types are put back as they were. The old code keeps running.
- **Code that a reload brought in fails later** (inside `fixed_update`, a node's function, a callback): the
  player goes back to the code from before that reload.

Each is written to the log with its file and line (`lua: main.lua:214: attempt to index a nil value`, then the
traceback) and comes back to `dev.mjs`. A dev cart also shows it on screen: a still, dark panel across the top
with the message in white (contrast 17:1). It stays until the next save that works; `lua_overlay off`
hides it. A release cart only logs.

## Release

`RELEASE=1 ./build.sh` packs the `.lua` files as Lua bytecode (`tools/luac.mjs`, the player's own Lua built as
a small WebAssembly program, so packing needs Node and no compiler). The game then starts without parsing its
source. For Lantern Trail (35 KB of Lua in three files) that is 0.25 ms to load the code instead of 1.7 ms
(`tools/startup.mjs` measures it); the rest of the start, the engine and the assets, is the same 1.3 s. Line numbers are kept, so an error in a release still names its file and line. The
player loads source or bytecode alike; a dev cart packs source.

## The debug requests underneath

`dev.mjs` uses the cart's debug channel, and so can anything else that speaks it (romdev's `wasm` tool):

| Request | What it does |
|---|---|
| write the bytes field `host.lua.inbox` | the files to send: `cwl1\n`, then per file `<name> <bytes>\n` and that many bytes, a NUL after the last (`-1` bytes: forget the file sent, use the packed one) |
| `lua_reload` | take the inbox, run every file again; replies `{"reloaded":true,"generation":N,...}` or `{"error":"main.lua:12: ..."}` |
| `lua_take` | take the inbox without reloading (a change too large for one inbox goes in parts) |
| `lua_has <file>...` | which files the cart has |
| `lua_errors`, `lua_overlay [on\|off]`, `lua_eval <hex source>` | the last error; the panel; run a chunk |

Debug fields: `lua.generation`, `lua.reloads`, `lua.reverts`, `lua.error_shown`, `lua.error`.
