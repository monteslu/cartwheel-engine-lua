// Tramontane's Lua rules under the engine's game-tree search, beside the C rules under the same search, with no GPU
// (tools/searchbench: the player's Lua with the runtime JIT, the engine's search and the player's search binding as
// one program under Node):
//   - the player's search binding: states as tables and as bytes, a rule that raises, state tables used again, and
//     the search's move list in priority order at every position of 200 random games (tools/searchbench/check.lua);
//   - the search of four positions with the Lua rules finds the C rules' move after the same number of positions and
//     steps (the Normal level here; `--full` runs Hard's 1,500,000 positions);
//   - every rule the search calls is compiled by the JIT, and the Lua searches take at most bounds.json's
//     search.step_ratio_max times the C searches (both inside the same program, each search's fastest of seven runs).
// CONTROLS that must fail: the list's order with two moves swapped; the bytes game scoring a win as a loss; the Lua
// rules valuing positions differently from C; the same run with the JIT refused (the interpreter alone is over the
// bound).
//
//   node tests/search.mjs [--full] [--json out/search.json]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), REPO = resolve(ROOT, '../..');
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const bounds = JSON.parse(readFileSync(join(ROOT, 'tests/bounds.json'), 'utf8')).search;
let failed = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };
const tool = join(REPO, 'tools/searchbench.mjs');
const run = (args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 1200000 });
const b = run(['--build', join(REPO, 'tools/searchbench/check.lua')]);
process.stdout.write(b.stdout);
if (b.status !== 0) { failed++; console.log(`FAIL the search binding's checks (exit ${b.status ?? b.signal})\n${(b.stderr || '').slice(-1200)}`); }
for (const [c, what] of [['order', 'two moves of the priority order swapped'], ['bytes', 'the bytes game scoring a win as a loss']]) {
  const r = run([join(REPO, 'tools/searchbench/check.lua'), c]);
  say(r.status !== 0 && /^FAIL /m.test(r.stdout), `CONTROL: ${what} ${r.status !== 0 ? 'fails the check: caught' : 'passed the check'}`);
}

const level = argv.includes('--full') ? [] : ['quick'];
const bench = (extra) => {
  const r = run([...extra, ...level, 'json']);
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('JSON '));
  return { status: r.status, out: line ? JSON.parse(line.slice(5).replace(/"([^"]+)":/g, '"$1":')) : null, text: `${r.stdout}${r.stderr}` };
};
const sum = (o, k) => o.search.reduce((t, s) => t + s[k], 0);
const ratioOf = (o) => sum(o, 'new_ms') / sum(o, 'c_ms'); // over the positions together, each search's fastest run
const a = bench([]);
if (!a.out) { say(false, `the search bench did not finish (exit ${a.status})\n${a.text.slice(-1500)}`); }
else {
  const o = a.out, n = o.search.length;
  say(a.status === 0 && o.search.every((s) => s.same_new && s.same_old), `the Lua rules under the search find the C rules' move after the same positions and steps at ${n} positions (${o.search.map((s) => s.nodes).join(', ')} positions searched)`);
  const cold = Object.entries(o.jit.rules).filter(([, v]) => !/^(specialized|compiled)$/.test(v));
  say(o.jit.enabled && !cold.length && !o.jit.failed, `the JIT compiled every rule the search calls (${o.jit.compiled} functions, ${o.jit.specialized} specialized, ${o.jit.failed} failed)${cold.length ? ': not ' + cold.map(([k, v]) => `${k} (${v})`).join(', ') : ''}`);
  const ratio = ratioOf(o);
  say(ratio <= bounds.step_ratio_max, `the searches with the Lua rules take ${ratio.toFixed(2)} times the searches with the C rules (bound ${bounds.step_ratio_max}); through the binding as the generator wrote it, ${(sum(o, 'old_ms') / sum(o, 'c_ms')).toFixed(2)} times; a call from the engine into Lua ${o.call.direct.toFixed(0)} ns (it was ${o.call.old.toFixed(0)})`);
  const c1 = bench(['rulectl']);
  say(c1.status !== 0 && /DIFFERS from C/.test(c1.text), `CONTROL: Lua rules that value positions differently ${c1.status !== 0 ? 'do not find the C search\'s answer: caught' : 'passed'}`);
  const c2 = bench(['--nojit']);
  const r2 = c2.out ? ratioOf(c2.out) : 0;
  say(c2.out && !c2.out.jit.enabled && r2 > bounds.step_ratio_max, `CONTROL: with the JIT refused the Lua search takes ${r2.toFixed(2)} times the C search, over the bound: caught`);
  if (opt('json')) {
    mkdirSync(dirname(resolve(opt('json'))), { recursive: true });
    writeFileSync(resolve(opt('json')), JSON.stringify({ ...o, ratio: +ratio.toFixed(3), nojit_ratio: +r2.toFixed(3), failed }, null, 1));
  }
}
console.log(failed ? `${failed} failed` : 'tramontane search: all passed');
process.exit(failed ? 1 : 0);
