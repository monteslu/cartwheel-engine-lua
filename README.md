# cartwheel-engine-lua

Write [cartwheel](https://github.com/monteslu/cartwheel-engine) games in Lua. A prebuilt player (the engine,
Lua 5.4 and the [lua-wasm-jit](https://github.com/monteslu/lua-wasm-jit) runtime JIT) runs a game's `.lua`
files and assets, so changing a game needs no compiler, and a running game picks up edits as they are saved.

Work in progress: nothing is released yet.

## Versions

Each release is built on one cartwheel engine release and carries its version plus an iteration number:
`0.117.8-1`, `0.117.8-2`, and so on. A new engine release starts again at `-1`.

## License

MIT (see [LICENSE](LICENSE)). Dependencies keep their own licenses.
