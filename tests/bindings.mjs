// The binding test: generated bindings called from Lua give what the same calls give in C.
// examples/bindtest/main.lua calls at least one generated binding of every header family (and the
// idioms: structs in and out as tables, arrays, out parameters, callbacks, C structs owned by Lua);
// examples/bindtest/c/main.c makes the same calls in C. Both carts run through romdev and answer the
// debug request `bindtest`; the answers must be the same text, case by case, on GL and on WebGPU.
//
//   node tests/bindings.mjs [--gpu gl|webgpu|both] [--tree build|build-rel]
//   node tests/bindings.mjs --static             only the part that needs no GPU: every family has a case
//   node tests/bindings.mjs --static --without <family>   the control: with that family's cases left out,
//                                                 the check must fail
// Control in the run itself: the case control.differs makes a different call in Lua on purpose; it must
// NOT match (so equal answers elsewhere mean equal calls, not a comparison that passes anything).
import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../tools/gen-bindings.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const tree = opt('tree', 'build'), gpuArg = opt('gpu', 'both'), without = opt('without', null);
let failed = 0;
const say = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };

// ── every header family that has a generated binding has a case that calls one ──
const { model, gen } = run();
const lua = readFileSync(join(ROOT, 'examples/bindtest/main.lua'), 'utf8').replace(/--[^\n]*/g, '');
const c = readFileSync(join(ROOT, 'examples/bindtest/c/main.c'), 'utf8');
const luaCases = [...lua.matchAll(/\bcase\("([a-z0-9_]+)\.([a-z0-9_]+)"/g)].map((m) => ({ name: `${m[1]}.${m[2]}`, family: m[1], at: m.index }));
luaCases.forEach((k, i) => { k.body = lua.slice(k.at, i + 1 < luaCases.length ? luaCases[i + 1].at : lua.length); });
const cCases = [...c.matchAll(/\bCASE\("([a-z0-9_.]+)"\)/g)].map((m) => m[1]);
say(JSON.stringify(luaCases.map((k) => k.name)) === JSON.stringify(cCases), `bindings: main.lua and c/main.c have the same ${cCases.length} cases in the same order`);
const familyOf = new Map([...gen.bound.keys()].map((n) => [n.replace(/^cw_/, ''), model.functions.get(n).family]));
const families = model.families.map((f) => f.name).filter((f) => [...gen.bound.keys()].some((n) => model.functions.get(n).family === f));
const uncovered = [];
let calls = new Set();
for (const fam of families) {
  const mine = luaCases.filter((k) => k.family === fam && fam !== without);
  const called = mine.flatMap((k) => [...k.body.matchAll(/\bcw\.([a-z0-9_]+)\s*\(/g)].map((m) => m[1])).filter((n) => familyOf.get(n) === fam);
  for (const n of called) calls.add(n);
  if (!called.length) uncovered.push(fam);
}
for (const k of luaCases) for (const m of k.body.matchAll(/\bcw\.([a-z0-9_]+)\s*\(/g)) if (familyOf.has(m[1])) calls.add(m[1]);
say(!uncovered.length, `bindings: ${families.length - uncovered.length} of the ${families.length} header families with generated bindings have a case that calls one (${calls.size} generated bindings called in all)${uncovered.length ? `; none for: ${uncovered.join(', ')}` : ''}`);
if (argv.includes('--static')) process.exit(failed ? 1 : 0);

// ── the same answers from Lua and from C ──
const { Romdev } = await import('../examples/lanterntrail/tests/lib/romdev.mjs');
const cart = (n) => join(ROOT, `examples/bindtest/${tree}/cart-wgpu/carts/${n}.wasc`);
async function answers(name, gpu) {
  const r = await Romdev.load({ cart: cart(name), gpu, label: 'bindings' });
  const out = {};
  try {
    await r.step(30);
    for (let page = 0; page < 20; page++) {
      const reply = await r.command(`bindtest ${page}`);
      if (!reply || !Object.keys(reply).length) break;
      Object.assign(out, reply);
    }
    if (name === 'bindtest') { const f = await r.fields(); if (f['lua.errors']) throw new Error(`the Lua cart reports ${f['lua.errors']} error(s): ${JSON.stringify(await r.command('lua_errors').catch((e) => e.message))}`); }
  } finally { await r.close(); }
  return out;
}
for (const gpu of gpuArg === 'both' ? ['gl', 'webgpu'] : [gpuArg]) {
  const [l, cc] = await Promise.all([answers('bindtest', gpu), answers('cbindtest', gpu)]);
  let same = 0;
  const bad = [];
  for (const name of cCases) {
    if (name === 'control.differs') continue;
    const a = JSON.stringify(l[name]), b = JSON.stringify(cc[name]);
    if (a !== undefined && a === b && !/ERROR/.test(a)) same++;
    else bad.push(`${name}: Lua ${a} C ${b}`);
  }
  say(!bad.length && same === cCases.length - 1, `bindings ${gpu}: ${same} of ${cCases.length - 1} cases give the same answers in Lua and in C${bad.length ? '\n     ' + bad.join('\n     ') : ''}`);
  const ctl = JSON.stringify(l['control.differs']) !== JSON.stringify(cc['control.differs']) && l['control.differs'] !== undefined;
  say(ctl, `bindings ${gpu} control: a case that makes another call in Lua answers ${JSON.stringify(l['control.differs'])}, ${ctl ? 'not' : 'the same as'} C's ${JSON.stringify(cc['control.differs'])}`);
}
process.exit(failed ? 1 : 0);
