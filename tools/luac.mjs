// Lua source to bytecode, by the player's own Lua (tools/luac/main.c as a WASI program: build/tools/luac.wasm,
// which ./build.sh makes). A release pack carries the bytecode under the source's name, so the game starts
// without parsing; the player reads either (player/main.c).
//
//   node tools/luac.mjs --root <game dir> --out <dir> [--strip] <file.lua>...
//
// writes <dir>/<file.lua> for each file (paths relative to --root). Line numbers and names are kept unless
// --strip, so an error in a release still names its file and line. A file that does not compile stops the
// run with Lua's message (file:line: ...).
import { closeSync, existsSync, mkdirSync, openSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.removeAllListeners('warning'); // node:wasi says it is experimental on every run
const { WASI } = await import('node:wasi');
const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const root = resolve(opt('root', '.')), out = resolve(opt('out', '')), strip = argv.includes('--strip');
const wasm = resolve(opt('luac', process.env.CWL_LUAC || join(HERE, '..', 'build/tools/luac.wasm')));
const files = argv.filter((a, i) => !a.startsWith('--') && !['--root', '--out', '--luac'].includes(argv[i - 1]));
if (!opt('out', '') || !files.length) { console.error('usage: node tools/luac.mjs --root <game dir> --out <dir> [--strip] <file.lua>...'); process.exit(2); }
if (!existsSync(wasm)) { console.error(`no ${wasm}: run ./build.sh (it builds the bytecode compiler)`); process.exit(2); }
const module = await WebAssembly.compile(await (await import('node:fs/promises')).readFile(wasm));

let before = 0, after = 0;
for (const f of files) {
  const src = join(root, f), dst = join(out, f);
  mkdirSync(dirname(dst), { recursive: true });
  const fin = openSync(src, 'r'), fout = openSync(dst, 'w');
  const wasi = new WASI({ version: 'preview1', args: ['luac', '@' + f, ...(strip ? ['strip'] : [])], stdin: fin, stdout: fout, stderr: 2, returnOnExit: true });
  const code = wasi.start(await WebAssembly.instantiate(module, wasi.getImportObject()));
  closeSync(fin);
  closeSync(fout);
  if (code) process.exit(1);
  before += statSync(src).size, after += statSync(dst).size;
}
if (argv.includes('--verbose')) console.log(`luac: ${files.length} file(s), ${before} bytes of source to ${after} bytes of bytecode`);
