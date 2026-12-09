// The binding generator: reads the pinned engine's API data (deps/cartwheel-api/api.json: every
// public cw_* function with its comment) and three.c's public header (t3_*), and writes the C the
// player compiles (player/gen/) and the Lua API reference (docs/api/).
//
//   node tools/gen-bindings.mjs            write player/gen/ and docs/api/
//   node tools/gen-bindings.mjs --check    exit 1 when either is stale
//   node tools/gen-bindings.mjs --report   what is bound, and why each of the others is not
//
// Rules: tools/bindgen/plan.mjs. Facts a signature does not carry: tools/bindgen/overrides.mjs.
// Functions bound by hand: every H(name) in player/bind.c. Left out: api/exclusions.txt
// (tests/coverage.mjs keeps that list honest).
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadModel, readExclusions, readHand, PATHS } from './bindgen/model.mjs';
import { generate } from './bindgen/emit.mjs';
import { docs } from './bindgen/docs.mjs';
import overrides from './bindgen/overrides.mjs';

export function run({ exclusions = readExclusions(), hand = readHand() } = {}) {
  const model = loadModel(overrides);
  const gen = generate(model, overrides, { hand, exclusions });
  return { model, gen, hand, exclusions };
}

function sync(dir, files, check, keep = () => false) {
  let stale = [];
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    const p = join(dir, name);
    if (!existsSync(p) || readFileSync(p, 'utf8') !== text) { stale.push(name); if (!check) writeFileSync(p, text); }
  }
  for (const name of readdirSync(dir)) if (!(name in files) && !keep(name)) { stale.push(name + ' (no longer generated)'); if (!check) rmSync(join(dir, name)); }
  return stale;
}

if (process.argv[1] && process.argv[1].endsWith('gen-bindings.mjs')) {
  const check = process.argv.includes('--check');
  const { model, gen, hand } = run();
  if (process.argv.includes('--report')) {
    const used = new Set(existsSync(PATHS.used) ? readFileSync(PATHS.used, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')) : []);
    const reasons = new Map();
    for (const [name, why] of gen.failed) { const k = why.replace(/\(.*\)$/, '').trim(); if (!reasons.has(k)) reasons.set(k, []); reasons.get(k).push(name); }
    for (const [k, v] of [...reasons].sort((a, b) => b[1].length - a[1].length)) console.log(`${v.length}\t${v.filter((n) => used.has(n)).length} used\t${k}`);
    const usedFailed = [...gen.failed].filter(([n]) => used.has(n));
    console.log(`\nbound ${gen.bound.size} generated + ${[...gen.skipped.values()].filter((v) => v === 'hand').length} by hand of ${model.functions.size}; not bound ${gen.failed.size} (${usedFailed.length} of them used by games)`);
    if (process.argv.includes('--used')) for (const [n, why] of usedFailed) console.log(`  ${n}: ${why}`);
    process.exit(0);
  }
  const stale = [...sync(PATHS.gen, gen.files, check).map((f) => 'player/gen/' + f), ...sync(PATHS.docs, docs(model, gen, hand), check).map((f) => 'docs/api/' + f)];
  if (check) {
    if (stale.length) { console.log(`stale (run node tools/gen-bindings.mjs):\n  ${stale.join('\n  ')}`); process.exit(1); }
    console.log(`gen-bindings --check: ok (${gen.bound.size} generated bindings, engine ${model.version})`);
  } else console.log(`player/gen: ${gen.bound.size} bindings in ${gen.families.length} files, ${gen.structs.info.size} structs; ${gen.failed.size} functions not bound${stale.length ? `; wrote ${stale.length} files` : '; nothing changed'}`);
}
