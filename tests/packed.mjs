// A game that was never compiled draws everything: Glow Yard (examples/glowyard: Lua and a scene file, with
// surfaces and lights Lantern Trail has none of: point lights and a spot light without a sun, clear coat, sheen,
// iridescence, a toon-shaded block, a see-through pane) packed by tools/pack.mjs onto the prebuilt player, run
// through romdev on GL and on WebGPU.
//
//   node tests/packed.mjs [--gpu gl|webgpu|both] [--kind release|dev] [--player <player.wasc>]
//        [--control <a player built with -DCWL_FULL_PLAYER=OFF>]
//
// It passes when, on each backend: no Lua error; every draw state has a program (none missing, none skipped, none
// drawn with a near program, no build failed); the game plays itself to its end (glow.done) with the same state
// (glow.hash) on both backends; the picture is a real one (many colours, lit) and GL and WebGPU agree on it.
// The pictures are kept in out/packed/ to be looked at.
// Control (--control): the same game on a player that has only Lantern Trail's own program table, as a C game
// carries: it must report missing programs, and the check says how many.
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
import { pack } from '../tools/pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const gpus = opt('gpu', 'both') === 'both' ? ['gl', 'webgpu'] : [opt('gpu')];
const kind = opt('kind', 'release');
const png = await import(join(ROOT, 'deps/cartwheel-sdk/linux-x64/tools/lib/png.mjs'));
const game = join(ROOT, 'examples/glowyard'), outDir = join(ROOT, 'out/packed');
mkdirSync(outDir, { recursive: true });
let failed = 0;
const say = (ok, line) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`); };

async function play(cart, gpu, tag) {
  const r = await Romdev.load({ cart, gpu, label: 'packed' });
  try {
    await r.stepTo(150);
    const mid = await r.shot(join(outDir, `${tag}-${gpu}-150.png`));
    await r.stepTo(420);
    const end = await r.shot(join(outDir, `${tag}-${gpu}-420.png`));
    return { f: await r.fields(), mid, end };
  } finally { await r.close(); }
}
/** colours in a picture (each channel cut to 5 bits) and the share of pixels lighter than near-black */
function look(file) {
  const { w, h, rgba } = png.readImage(file);
  const seen = new Set();
  let lit = 0;
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    seen.add((r >> 3) << 10 | (g >> 3) << 5 | (b >> 3));
    if (r + g + b > 90) lit++;
  }
  return { colours: seen.size, lit: lit / (w * h), w, h, rgba };
}
function differing(a, b, fuzz) {
  let n = 0;
  for (let i = 0; i < a.w * a.h; i++) {
    const d = Math.max(Math.abs(a.rgba[i * 4] - b.rgba[i * 4]), Math.abs(a.rgba[i * 4 + 1] - b.rgba[i * 4 + 1]), Math.abs(a.rgba[i * 4 + 2] - b.rgba[i * 4 + 2]));
    if (d > fuzz) n++;
  }
  return n / (a.w * a.h);
}

// packed here, by the tool a game maker runs: no compiler, no link
const packed = await pack({ game, roots: 'roots_auto.txt', name: 'glowyard_auto', release: kind === 'release', player: opt('player', undefined),
  out: join(game, 'build', `glowyard_auto-${kind}.wasc`), work: join(game, 'build', 'pack', `glowyard_auto-${kind}`) });
console.log(`     packed ${packed.name} onto ${packed.player} (${(packed.size / 1048576).toFixed(1)} MB, ${packed.bytecode ? 'bytecode' : 'source'})`);
const got = {};
for (const gpu of gpus) {
  const { f, mid, end } = got[gpu] = await play(packed.out, gpu, kind);
  say(f['lua.errors'] === 0, `packed ${gpu}: ${f['lua.errors']} Lua errors${f['lua.error'] ? ': ' + f['lua.error'] : ''}`);
  const drawn = f['cw.three.missing'] === 0 && f['cw.three.undrawn'] === 0 && f['cw.three.covered'] === 0 && f['lua.programs_failed'] === 0;
  say(drawn, `packed ${gpu}: every draw state has a program (missing ${f['cw.three.missing']}, not drawn ${f['cw.three.undrawn']}, near programs ${f['cw.three.covered']}, builds failed ${f['lua.programs_failed']})` +
    (drawn ? '' : `: ${String(f['cw.three.missing_states']).trim().split('\n').join(', ')}`));
  const built = String(f['lua.programs_built_states'] || '').trim().split('\n').filter(Boolean);
  console.log(`     ${gpu}: ${f['lua.programs_table']} states in the player's tables; ${built.length} built at run time in ${(f['host.lua.programs_build_us'] / 1000).toFixed(0)} ms ` +
    `(the longest ${(f['host.lua.programs_build_max_us'] / 1000).toFixed(0)} ms): ${built.join(', ') || 'none'}`);
  say(f['glow.done'] === 1 && f['glow.awake'] === 5, `packed ${gpu}: the game played itself to the end (${f['glow.awake']} of 5 statues awake at tick ${f['glow.ticks']})`);
  for (const [name, file] of [['frame 150', mid], ['frame 420', end]]) {
    const p = look(file);
    say(p.colours >= 400 && p.lit >= 0.15, `packed ${gpu} ${name}: a picture with ${p.colours} colours, ${(p.lit * 100).toFixed(0)}% of it lit (at least 400 and 15%): ${file}`);
  }
}
if (gpus.length === 2) {
  const same = got.gl.f['glow.hash'] === got.webgpu.f['glow.hash'] && got.gl.f['glow.hash'] !== undefined;
  say(same, `packed: the same game state on GL and WebGPU (glow.hash ${got.gl.f['glow.hash']} and ${got.webgpu.f['glow.hash']})`);
  const d = differing(look(got.gl.end), look(got.webgpu.end), 8);
  say(d <= 0.02, `packed: the WebGPU picture against the GL one: ${(d * 100).toFixed(2)}% of pixels differ by more than 8 levels (bound 2%)`);
}
// the starter template (templates/starter), as someone who just copied it would run it: packed onto the dev player
{
  const dev = existsSync(join(ROOT, 'build/player/player-dev.wasc')) ? join(ROOT, 'build/player/player-dev.wasc') : undefined;
  const t = await pack({ game: join(ROOT, 'templates/starter'), player: opt('player', dev), out: join(game, 'build', 'starter-template.wasc'), work: join(game, 'build', 'pack', 'starter-template') });
  for (const gpu of gpus) {
    const r = await Romdev.load({ cart: t.out, gpu, label: 'template' });
    try {
      await r.stepTo(60);
      const file = await r.shot(join(outDir, `template-${gpu}-60.png`)), f = await r.fields(), p = look(file);
      const ok = f['lua.errors'] === 0 && f['cw.three.missing'] === 0 && f['cw.three.undrawn'] === 0 && f['lua.programs_failed'] === 0 && p.colours >= 200 && p.lit >= 0.5;
      say(ok, `template ${gpu}: the starter template runs as copied (${f['lua.errors']} Lua errors, ${f['cw.three.missing']} states without a program, ${f['lua.programs_built']} built at run time; a picture of ${p.colours} colours): ${file}`);
    } finally { await r.close(); }
  }
}
const controlPlayer = opt('control', null);
if (controlPlayer) {
  const c = await pack({ game, roots: 'roots_auto.txt', name: 'glowyard_auto', player: resolve(controlPlayer),
    out: join(game, 'build', 'control', 'glowyard_auto.wasc'), work: join(game, 'build', 'control', 'pack') });
  for (const gpu of gpus) {
    const { f, end } = await play(c.out, gpu, 'control');
    const missing = f['cw.three.missing'] || 0;
    say(missing > 0, `packed ${gpu} control: on a player with only Lantern Trail's own table ${missing} draw state(s) have no program, ${f['cw.three.undrawn']} of them not drawn at all` +
      (missing > 0 ? ` (as it must: ${String(f['cw.three.missing_states']).trim().split('\n').slice(0, 4).join(', ')}${missing > 4 ? ', ...' : ''}); picture ${end}` : ': it must miss some'));
  }
}
process.exit(failed ? 1 : 0);
