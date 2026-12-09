// Runs tools/searchbench (build/tools/searchbench.wasm; `node tools/searchbench.mjs --build` makes it): what a call
// from the engine's game-tree search into rules written in Lua costs, piece by piece, on this machine's CPU with no
// GPU and no cart host. The program is the player's own Lua with the runtime JIT, the engine's own search and the
// player's search binding; this file is its host: WASI, and the JIT's link call as a cart's host answers it.
//
//   node tools/searchbench.mjs [--build] [--nojit] [--engine] [script.lua] [arg ...]
//     --build    build the program first (scripts/lib.sh, searchbench_wasm)
//     --nojit    the host refuses to link compiled code: the interpreter alone (a control)
//     --engine   the program built with CWL_SEARCH_SRC (an engine search.c tried before its release)
// The default script is tools/searchbench/bench.lua; its output is the script's.
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

process.removeAllListeners('warning');
const { WASI } = await import('node:wasi');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let argv = process.argv.slice(2);
const flag = (f) => { const i = argv.indexOf(f); if (i < 0) return false; argv.splice(i, 1); return true; };
const build = flag('--build'), nojit = flag('--nojit'), engine = flag('--engine');
if (build) {
  const b = spawnSync('bash', ['-c', `. "${join(ROOT, 'scripts/lib.sh')}" && searchbench_wasm`], { stdio: ['ignore', 'ignore', 'inherit'], env: process.env });
  if (b.status !== 0) process.exit(b.status || 1);
}
const wasm = resolve(process.env.CWL_SEARCHBENCH || join(ROOT, `build/tools/searchbench${engine ? '-engine' : ''}.wasm`));
if (!existsSync(wasm)) { console.error(`no ${wasm}: run node tools/searchbench.mjs --build`); process.exit(2); }
if (!argv.length || !/\.lua$/.test(argv[0])) argv = [join(ROOT, 'tools/searchbench/bench.lua'), ...argv];
const inside = (a) => {
  const p = resolve(a), rel = relative(ROOT, p);
  return existsSync(p) && !rel.startsWith('..') ? '/repo/' + rel.split(sep).join('/') : a;
};
const wasi = new WASI({ version: 'preview1', args: ['searchbench', ...argv.map(inside)], preopens: { '/repo': ROOT }, returnOnExit: true });
const module = await WebAssembly.compile(readFileSync(wasm));
const memory = new WebAssembly.Memory({ initial: WebAssembly.Module.imports(module).some((i) => i.kind === 'memory') ? 1024 : 1, maximum: 16384, shared: true });
let instance;
const stats = { linked: 0, refused: 0, bytes: 0 };
const env = {
  memory,
  // the JIT's link call (wasmcart's SPEC, "Runtime code generation"): a module that imports only from `cart`,
  // instantiated against this program's exports, its functions put in the function table; the first slot
  wc_jit_link(ptr, len, result) {
    const write = (v) => { if (result) new DataView(memory.buffer).setInt32(result, v, true); return v; };
    if (nojit) { stats.refused++; return write(-1); }
    try {
      const mod = new WebAssembly.Module(new Uint8Array(memory.buffer, ptr, len).slice());
      const cart = {};
      for (const imp of WebAssembly.Module.imports(mod)) {
        if (imp.module !== 'cart') throw new Error(`import from ${imp.module}`);
        cart[imp.name] = imp.kind === 'memory' ? memory : instance.exports[imp.name];
        if (cart[imp.name] === undefined) throw new Error(`cart.${imp.name} is not exported`);
      }
      const inst = new WebAssembly.Instance(mod, { cart });
      const fns = WebAssembly.Module.exports(mod).filter((e) => e.kind === 'function');
      const table = instance.exports.__indirect_function_table;
      const first = table.grow(fns.length);
      fns.forEach((f, i) => table.set(first + i, inst.exports[f.name]));
      stats.linked += fns.length; stats.bytes += len;
      return write(first);
    } catch (e) { stats.refused++; if (process.env.SB_VERBOSE) console.error('jit link refused: ' + e.message); return write(-1); }
  },
  wc_jit_config(key) { return key === 1 && nojit ? 1 : -1; },
  wc_jit_unlink() {},
};
const imports = { ...wasi.getImportObject(), env, wasi: { 'thread-spawn': () => -1 } };
instance = await WebAssembly.instantiate(module, imports);
const code = wasi.start(instance) || 0;
if (process.env.SB_VERBOSE) console.error(`jit: ${stats.linked} functions linked (${stats.bytes} bytes), ${stats.refused} refused`);
process.exit(code);
