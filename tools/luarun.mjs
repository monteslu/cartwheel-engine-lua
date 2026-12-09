// Runs a Lua script with the player's own Lua and nothing else (tools/luarun/main.c as a WASI program:
// build/tools/luarun.wasm, which ./build.sh makes): a game's Lua that needs no engine, its rules say, on any machine
// with Node. No GPU, no C compiler, no JIT (the interpreter alone).
//
//   node tools/luarun.mjs <script.lua> [arg ...]
//
// The script sees the repository as /repo: a path it is given under the repository reaches it as /repo/<path>, and
// this tool turns such arguments (and the script's own path) into that form. Its output is the script's.
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

process.removeAllListeners('warning'); // node:wasi says it is experimental on every run
const { WASI } = await import('node:wasi');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wasm = resolve(process.env.CWL_LUARUN || join(ROOT, 'build/tools/luarun.wasm'));
const argv = process.argv.slice(2);
if (!argv.length) { console.error('usage: node tools/luarun.mjs <script.lua> [arg ...]'); process.exit(2); }
if (!existsSync(wasm)) { console.error(`no ${wasm}: run ./build.sh (it builds the interpreter)`); process.exit(2); }
// an argument that names something under the repository is handed over as its /repo path
const inside = (a) => {
  const p = resolve(a), rel = relative(ROOT, p);
  return existsSync(p) && !rel.startsWith('..') ? '/repo/' + rel.split(sep).join('/') : a;
};
const wasi = new WASI({ version: 'preview1', args: ['luarun', ...argv.map(inside)], preopens: { '/repo': ROOT }, returnOnExit: true });
const module = await WebAssembly.compile(await (await import('node:fs/promises')).readFile(wasm));
const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
process.exit(wasi.start(instance) || 0);
