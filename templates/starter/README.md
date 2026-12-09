# A Lua game on cartwheel

`main.lua` (the code), `main.cwscene` (the world), `project.cwproj` (settings and the input map) and `roots.txt`
(what ships). `cartwheel-lua new <dir>` makes a copy named after its directory.

```sh
cartwheel-lua run .              # play it in a window; every save of a .lua file goes into the running game
cartwheel-lua pack . --release   # build/<app>.wasc: the cart to give to people, for any wasmcart host
cartwheel-lua export .           # a native game folder for this system
cartwheel-lua dev .              # the dev loop on a romdev server (coding agents: AGENTS.md)
```

`cartwheel-lua` is the program at the top of a release's archive for your system (in a checkout of
cartwheel-engine-lua, `node tools/cartwheel-lua.mjs`). Nothing here needs a compiler.

The engine's calls are the table `cw` (`cw_node_get` in the engine's C documentation is `cw.node_get`); the API
reference (`docs/api/README.md` beside the program) lists every one. Set `name` in `project.cwproj`.
