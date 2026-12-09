// Edit to screen, measured through the real thing: tools/dev.mjs runs a game's cart on a host, this saves a
// changed main.lua into the game directory it watches, and the clock runs from the save to the picture of the
// first frame drawn by the new code (dev.mjs's --shots) being on disk.
//
//   node tools/dev-measure.mjs <game dir> --host romdev|native [--gpu gl|webgpu] [--app <name>] [--runs 5]
//        [--play] [--player <wasmcart-run>] [--out out/dev-measure] [--warm 4]
//
// It works on a copy of the game's .lua files (out/dev-measure/game), not the game's own. Each run changes
// the HUD line "find the lantern" to "EDIT <n>" and saves. Around the runs it reads the game's state (ticks,
// lanterns, position) to show the game went on where it was, saves one file that does not compile (the error
// must come back naming the line, the game must go on) and the fix. Prints one JSON line per save, then a
// summary; exit 1 when a save took a second or more, state was lost or a step failed.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const game = resolve(argv[0]), host = opt('host', 'romdev'), gpu = opt('gpu', host === 'native' ? 'webgpu' : 'gl');
const runs = +opt('runs', 5), out = resolve(opt('out', 'out/dev-measure')), tag = `${host}-${gpu}${argv.includes('--play') ? '-play' : ''}`;
const app = opt('app', /^app *= *"?([A-Za-z_]\w*)/m.exec(readFileSync(join(game, 'project.cwproj'), 'utf8'))[1]);
const cart = resolve(opt('cart', join(game, 'build/cart-wgpu/carts', `${app}.wasc`)));
const copy = join(out, `game-${tag}`), shots = join(out, `shots-${tag}`);
rmSync(copy, { recursive: true, force: true });
rmSync(shots, { recursive: true, force: true });
mkdirSync(copy, { recursive: true });
for (const f of readdirSync(game)) if (f.endsWith('.lua') || f === 'project.cwproj') copyFileSync(join(game, f), join(copy, f));
const MAIN = readFileSync(join(game, 'main.lua'), 'utf8');
if (!MAIN.includes('"find the lantern"')) throw new Error('main.lua has no "find the lantern" line to edit');

const args = [join(HERE, 'dev.mjs'), copy, ...(argv.includes('--verbose') ? ['--verbose'] : []), '--host', host, '--gpu', gpu, '--app', app, '--cart', cart, '--json', '--shots', shots,
  ...(argv.includes('--play') ? ['--play'] : []), ...(host === 'native' ? ['--headless', ...(opt('player', '') ? ['--player', resolve(opt('player'))] : [])] : ['--frames', opt('frames', '250'), '--session', `measure-${process.pid}`])];
// a native run on a machine with a test GPU set up (the engine SDK's tools/lib/wgpu-pin.mjs) stays on that GPU
// and off the desktop
const env = { ...process.env };
if (host === 'native') {
  try {
    const pin = await import(pathToFileURL(join(game, 'deps/cartwheel-sdk/linux-x64/tools/lib/wgpu-pin.mjs')));
    Object.assign(env, gpu === 'webgpu' ? pin.wgpuPin().env : pin.glPin()?.env);
    pin.scrubDisplay(env);
  } catch (e) { console.error(`dev-measure: no test GPU pin (${e.message.slice(0, 80)})`); }
}
const dev = spawn('node', args, { stdio: ['pipe', 'pipe', 'inherit'], env });
const waiting = [];
const events = [];
createInterface({ input: dev.stdout }).on('line', (line) => {
  let e;
  try { e = JSON.parse(line); } catch { return; }
  e.at = performance.now();
  events.push(e);
  const i = waiting.findIndex((w) => w.test(e));
  if (i >= 0) waiting.splice(i, 1)[0].resolve(e);
});
let ended = false;
dev.on('close', (code) => { ended = true; for (const w of waiting.splice(0)) w.reject(new Error(`dev.mjs ended (${code})`)); });
const next = (test, ms = 60000) => new Promise((resolve, reject) => {
  const w = { test, resolve, reject };
  waiting.push(w);
  setTimeout(() => { const i = waiting.indexOf(w); if (i >= 0) { waiting.splice(i, 1); reject(new Error('dev.mjs: no such event within ' + ms + ' ms; last: ' + JSON.stringify(events.slice(-2)))); } }, ms).unref();
});
const ask = async (text) => { const got = next((e) => e.event === 'reply' || (e.event === 'error' && !e.files)); dev.stdin.write(`cmd ${text}\n`); const e = await got; if (e.event === 'error') throw new Error(e.error); return e.reply; };
const evalLua = (src) => ask(`lua_eval ${Buffer.from(src).toString('hex')}`);
const state = async () => {
  const s = await evalLua('local G = persist.game.G; local x, y, z = 0, 0, 0; if G.player[1] then x, y, z = cw.node3d_position(G.player[1]) end; return string.format("%d %d %.2f %.2f %.2f", G.ticks, G.lanterns, x, y, z)');
  const [ticks, lanterns, x, y, z] = s.split(' ').map(Number);
  return { ticks, lanterns, pos: [x, y, z] };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
try {
  const ready = await next((e) => e.event === 'ready', 120000);
  if (host === 'native') { // it plays by itself: wait until the autopilot is in the game
    for (let i = 0; i < 60 && (await state()).ticks < 200; i++) await sleep(500);
  }
  const before = await state();
  const save = async (name, text) => {
    const got = next((e) => (e.event === 'reload' || e.event === 'error') && e.files);
    const t0 = performance.now();
    writeFileSync(join(copy, name), text);
    const e = await got;
    return { e, ms: +(e.at - t0).toFixed(1) };
  };
  const times = [];
  const warm = +opt('warm', 1);
  for (let i = 1; i <= runs + warm; i++) {
    const { e, ms } = await save('main.lua', MAIN.replace('"find the lantern"', `"EDIT ${i}"`));
    const row = { host, gpu, run: i - warm, edit_to_screen_ms: ms, parts: e.ms, ok: e.event === 'reload', shot: e.shot, generation: e.reply?.generation, in_cart_us: e.reply?.us };
    console.log(JSON.stringify(row));
    if (e.event !== 'reload' || !existsSync(e.shot)) bad++;
    if (i > warm) times.push(ms);
    await sleep(host === 'native' ? 400 : 50);
  }
  const mid = await state();
  // a file that does not compile, then the fix
  const broken = await save('main.lua', MAIN + '\nthis is not lua(\n');
  const line = MAIN.split('\n').length + 1;
  const named = broken.e.event === 'error' && new RegExp(`main\\.lua:${line}:`).test(broken.e.error);
  console.log(JSON.stringify({ host, gpu, run: 'syntax error', edit_to_screen_ms: broken.ms, error: broken.e.error, names_the_line: named, shot: broken.e.shot }));
  if (!named) bad++;
  await sleep(300);
  const during = await state();
  const fixed = await save('main.lua', MAIN.replace('"find the lantern"', '"EDIT fixed"'));
  console.log(JSON.stringify({ host, gpu, run: 'fix', edit_to_screen_ms: fixed.ms, ok: fixed.e.event === 'reload', shot: fixed.e.shot }));
  if (fixed.e.event !== 'reload') bad++;
  const after = await state();
  const sorted = [...times].sort((a, b) => a - b);
  const kept = mid.ticks > before.ticks && mid.lanterns >= before.lanterns && during.ticks >= mid.ticks && after.ticks >= during.ticks && after.lanterns >= before.lanterns && before.ticks > 0;
  const summary = { host, gpu, play: argv.includes('--play'), runs: times.length, edit_to_screen_ms: { min: sorted[0], median: sorted[sorted.length >> 1], max: sorted[sorted.length - 1] },
    under_1s: sorted[sorted.length - 1] < 1000, state: { before, after_the_saves: mid, with_the_error_showing: during, after_the_fix: after, kept }, ready: { session: ready.session, files: ready.files, ignored: ready.ignored } };
  console.log(JSON.stringify(summary));
  if (!summary.under_1s || !kept) bad++;
} catch (e) {
  console.error('dev-measure: ' + e.message);
  bad++;
} finally {
  if (!ended) { dev.stdin.write('quit\n'); await new Promise((r) => { dev.on('close', r); setTimeout(r, 8000).unref(); }); }
  rmSync(copy, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
