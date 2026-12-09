// The coverage check: every public function of the pinned engine (and three.c) is bound, or is
// listed in api/exclusions.txt with a reason. The list can only shrink:
//   - a listed function that is bound fails the check (delete its line);
//   - a listed function that no longer exists fails it;
//   - a plain line's reason must be the generator's own reason for not binding it, so a function the
//     generator can bind cannot be parked there; a line starting with ! is a function left out on
//     purpose (the generator skips it), with the reason written by a person.
// It also holds the generated C to the plan: every bound name must be registered in player/gen/
// (or by hand in player/bind.c), so a binding dropped from the files fails here.
//
//   node tests/coverage.mjs                 the check
//   node tests/coverage.mjs --gen <dir>     against another copy of player/gen (the control uses it)
//   node tests/coverage.mjs --exclusions <file>
//   node tests/coverage.mjs --init          write api/exclusions.txt from the generator's reasons (keeps ! lines)
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../tools/gen-bindings.mjs';
import { readExclusions, readHand, PATHS } from '../tools/bindgen/model.mjs';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const genDir = opt('gen', PATHS.gen), exPath = opt('exclusions', PATHS.exclusions);
const exclusions = readExclusions(exPath);
const hand = readHand();
const { model, gen } = run({ exclusions, hand });
const lua = (n) => n.replace(/^cw_/, '');

if (argv.includes('--init')) {
  const lines = ['# Public functions with no Lua binding, each with its reason. tests/coverage.mjs keeps this list honest:',
    '# a plain line carries the generator\'s own reason (it cannot be bound as the signature stands); a line',
    '# starting with ! is left out on purpose. A function that is bound, or gone, must leave the list.'];
  for (const [n, e] of exclusions) if (e.policy && model.functions.has(n)) lines.push(`!${n}: ${e.reason}`);
  for (const [n, why] of [...gen.failed].sort((a, b) => a[0].localeCompare(b[0]))) lines.push(`${n}: ${why}`);
  writeFileSync(exPath, lines.join('\n') + '\n');
  console.log(`api/exclusions.txt: ${lines.length - 3} functions`);
  process.exit(0);
}

const errors = [];
// what the C files really register
const registered = new Set();
for (const f of readdirSync(genDir).filter((f) => /^bind_.*\.c$/.test(f)))
  for (const m of readFileSync(join(genDir, f), 'utf8').matchAll(/^\s*\{ "(\w+)", l_(\w+) \},$/gm)) registered.add(m[1]);
const isBound = (name) => gen.bound.has(name) || hand.has(lua(name));
let nBound = 0, nHand = 0;
for (const f of model.functions.values()) {
  const ex = exclusions.get(f.name);
  if (hand.has(lua(f.name))) { nHand++; if (ex) errors.push(`${f.name} is bound by hand and still listed in the exclusions: delete its line (the list only shrinks)`); continue; }
  if (gen.bound.has(f.name)) {
    nBound++;
    if (ex) errors.push(`${f.name} is bound now and still listed in the exclusions: delete its line (the list only shrinks)`);
    if (!registered.has(lua(f.name))) errors.push(`${f.name} should be bound but ${genDir} does not register cw.${lua(f.name)}: run node tools/gen-bindings.mjs`);
    continue;
  }
  if (!ex) { errors.push(`${f.name} is neither bound nor listed in api/exclusions.txt (${gen.failed.get(f.name) || 'left out'})`); continue; }
  if (!ex.policy && gen.failed.get(f.name) !== ex.reason) errors.push(`${f.name}: the exclusions give "${ex.reason}", the generator's reason is "${gen.failed.get(f.name)}"`);
}
for (const n of exclusions.keys()) if (!model.functions.has(n)) errors.push(`${n} is listed in the exclusions and is not a public function (any more): delete its line`);
for (const n of registered) if (!model.functions.has('cw_' + n) && !model.functions.has(n)) errors.push(`player/gen registers cw.${n}, which is no public function`);

// the calls the C games make
const used = existsSync(PATHS.used) ? readFileSync(PATHS.used, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')) : [];
const usedOut = used.filter((n) => model.functions.has(n) && !isBound(n));
for (const n of used) if (!model.functions.has(n)) errors.push(`api/used-by-games.txt lists ${n}, which is no public function of engine ${model.version}: run tools/bindgen/scan-used.mjs again`);
const usedCw = used.filter((n) => n.startsWith('cw_')), usedT3 = used.filter((n) => n.startsWith('t3_'));
const out = (list) => list.filter((n) => !isBound(n)).length;

if (errors.length) { console.log(errors.map((e) => 'FAIL ' + e).join('\n')); console.log(`coverage: ${errors.length} problem(s)`); process.exit(1); }
console.log(`coverage: ok. engine ${model.version}: ${model.functions.size} public functions, ${nBound} generated + ${nHand} by hand = ${nBound + nHand} bound, ${exclusions.size} excluded with a reason (${[...exclusions.values()].filter((e) => e.policy).length} on purpose)`);
console.log(`used by the C games: ${usedCw.length} cw_* (${usedCw.length - out(usedCw)} bound), ${usedT3.length} t3_* (${usedT3.length - out(usedT3)} bound)`);
for (const n of usedOut) console.log(`  not bound: ${n}: ${exclusions.get(n).reason}`);
