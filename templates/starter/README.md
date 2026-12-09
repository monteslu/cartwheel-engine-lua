# A Lua game on cartwheel

Copy this directory, rename it, and it is your game: `main.lua` (the code), `main.cwscene` (the world),
`project.cwproj` (settings and the input map) and `roots.txt` (what ships).

```sh
node <tools>/tools/pack.mjs .            # build/mygame.wasc: the dev cart (a Lua error shows on screen)
node <tools>/tools/dev.mjs .             # run it and keep it in step with every save
node <tools>/tools/pack.mjs . --release  # the cart to give to people (optimized player, Lua as bytecode)
node <tools>/tools/export-native.mjs .   # a native program of it, for this machine
```

`<tools>` is where the cartwheel-engine-lua tools archive was unpacked. Nothing here needs a compiler.

The engine's calls are the table `cw` (`cw_node_get` in the engine's C documentation is `cw.node_get`); the API
reference lists every one. Set `app` and `name` in `project.cwproj` first.
