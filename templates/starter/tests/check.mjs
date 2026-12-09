#!/usr/bin/env node
// The game's checks, through romdev, on the cart a release ships (build/release/<app>.wasc: what
// `node scripts/package.mjs wasc` attaches as <app>-<version>.wasc), on GL and on WebGPU:
//   - it starts with no Lua error and draws every material from a program (none missing, none failed);
//   - the pad moves the block (the d-pad's right, held a second, moves game.x_cm, the number the world shows);
//   - a real picture (enough colours, most of it lit);
//   - GL and WebGPU reach the same state and nearly the same picture.
// Then the control, which must fail: the same check on a copy of the game whose main.lua stops with an error. A check
// whose control passes could not tell a broken game from a working one, and is reported as a failure.
//
//   node tests/check.mjs [--gpu gl|webgpu|both] [--cart <file.wasc>] [--no-control]
//
// romdev must be running (npx romdevtools: AGENTS.md); ROMDEV_URL names another server. Pictures: out/check/.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { toolsDir } from '../scripts/cwl.mjs';
import { differing, look } from './lib/image.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const gpuArg = opt('--gpu', 'both');
const gpus = gpuArg === 'both' ? ['gl', 'webgpu'] : [gpuArg];
const tools = await toolsDir();
const { Romdev } = await import(pathToFileURL(join(tools, 'tools', 'lib', 'romdev.mjs')).href);
const out = join(ROOT, 'out', 'check');
mkdirSync(out, { recursive: true });
const app = /^\s*app\s*=\s*(\S+)/m.exec(readFileSync(join(ROOT, 'project.cwproj'), 'utf8'))?.[1];

function packRelease(game, file) {
  const r = spawnSync(process.execPath, [join(tools, 'tools', 'pack.mjs'), game, '--release', '-o', file], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (r.status !== 0) throw new Error(`packing ${game} failed`);
  return file;
}

let failed = 0;
const say = (ok, line) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`); return ok; };

/** one run: start, idle half a second, hold right a second; the fields, the picture and what is wrong */
async function play(cart, gpu, label) {
  const r = await Romdev.load({ cart, gpu, label });
  try {
    await r.step(30);
    const before = (await r.fields())['game.x_cm'];
    await r.run([{ pads: [{ buttons: ['right'] }], frames: 60 }, { pads: [{}], frames: 10 }]);
    const f = await r.fields();
    const shot = await r.shot(join(out, `${label}-${gpu}.png`));
    const p = look(shot);
    const wrong = [];
    if (f['lua.errors'] !== 0) wrong.push(`${f['lua.errors']} Lua error(s)`);
    if (f['cw.three.missing'] !== 0) wrong.push(`${f['cw.three.missing']} draw state(s) without a program`);
    if (f['cw.three.undrawn'] !== 0) wrong.push(`${f['cw.three.undrawn']} draw state(s) not drawn`);
    if ((f['lua.programs_failed'] || 0) !== 0) wrong.push(`${f['lua.programs_failed']} program build(s) failed`);
    const moved = typeof before === 'number' && typeof f['game.x_cm'] === 'number' ? f['game.x_cm'] - before : NaN;
    if (!(moved >= 200)) wrong.push(`the pad moved the block ${moved} cm (at least 200)`);
    if (p.colours < 100 || p.lit < 0.5) wrong.push(`a picture of ${p.colours} colours, ${(p.lit * 100).toFixed(0)}% lit (at least 100 and 50%)`);
    return { f, p, shot, moved, wrong };
  } finally { await r.close(); }
}

const cart = opt('--cart') ? resolve(opt('--cart')) : packRelease(ROOT, join(ROOT, 'build', 'release', `${app}.wasc`));
const got = {};
for (const gpu of gpus) {
  const g = got[gpu] = await play(cart, gpu, 'game');
  say(!g.wrong.length, `${gpu}: ${g.wrong.length ? g.wrong.join('; ') : `starts, draws, the pad moved the block ${g.moved} cm, ${g.f['game.found']} gem(s), a picture of ${g.p.colours} colours`}: ${g.shot}`);
}
if (gpus.length === 2) {
  const same = got.gl.f['game.x_cm'] === got.webgpu.f['game.x_cm'] && got.gl.f['game.found'] === got.webgpu.f['game.found'];
  say(same, `the same state on GL and WebGPU (game.x_cm ${got.gl.f['game.x_cm']} and ${got.webgpu.f['game.x_cm']}, game.found ${got.gl.f['game.found']} and ${got.webgpu.f['game.found']})`);
  const d = differing(got.gl.p, got.webgpu.p, 8);
  say(d <= 0.02, `the WebGPU picture against the GL one: ${(d * 100).toFixed(2)}% of pixels differ by more than 8 levels (at most 2%)`);
}
if (!argv.includes('--no-control')) {
  // the control: the game with an error at the end of main.lua, packed and checked the same way: it must fail
  const copy = join(ROOT, 'build', 'control', 'game');
  rmSync(copy, { recursive: true, force: true });
  for (const n of readdirSync(ROOT)) {
    if (!/^(build|out|\.git|\.cartwheel-lua|\.cwcache|node_modules)$/.test(n)) cpSync(join(ROOT, n), join(copy, n), { recursive: true });
  }
  writeFileSync(join(copy, 'main.lua'), readFileSync(join(copy, 'main.lua'), 'utf8') + '\nerror("the control: a game that stops with an error")\n');
  const c = packRelease(copy, join(ROOT, 'build', 'control', `${app}.wasc`));
  for (const gpu of gpus) {
    const g = await play(c, gpu, 'control');
    say(g.wrong.length > 0, `${gpu} control (main.lua ends in an error): ${g.wrong.length ? `fails, as it must: ${g.wrong.join('; ')}` : 'passed: this check cannot tell a broken game from a working one'}`);
  }
}
console.log(failed ? `${failed} check(s) failed` : 'every check passed');
process.exit(failed ? 1 : 0);
