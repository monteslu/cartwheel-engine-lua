// Edit-to-screen time on romdev: a running Lua cart takes a changed main.lua over the debug channel and shows it,
// with the game's state kept. Prints one JSON line of timings (milliseconds):
//   send      the new source to the cart (lua_src requests)
//   reload    lua_reload: the file runs again, the hooks it defines replace the old ones
//   frame     one frame with the new code, and a screenshot of it
//   total     the three together: saving the file to seeing the change
//   relaunch  for comparison: loading the cart again and playing back to the same frame (what a rebuilt C cart
//             needs after its build)
// The edit: the HUD line "find the lantern" becomes "FIND THE LANTERN (edited)", and SPEED is unchanged, so the
// game's state must carry on: game.ticks keeps counting and game.lanterns is kept.
//
//   node tools/reload.mjs <cart.wasc> <main.lua> [--gpu gl] [--frame 250] [--chunk 3000] [--out <dir>] [--bad]
// --bad sends a file with a syntax error instead: the reload must be refused and the old code keep running.
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const cart = resolve(argv[0]), gpu = opt('gpu', 'gl'), at = +opt('frame', 250), chunk = +opt('chunk', 3000), out = resolve(opt('out', 'out/reload'));
mkdirSync(out, { recursive: true });
let src = readFileSync(argv[1], 'utf8').replace('"find the lantern"', '"FIND THE LANTERN (edited)"');
if (argv.includes('--bad')) src += '\nthis is not lua(\n';
const hex = Buffer.from(src).toString('hex');
const now = () => performance.now();

const t_load = now();
const r = await Romdev.load({ cart, gpu, label: 'reload' });
try {
  await r.step(at);
  const relaunch = now() - t_load;
  await r.shot(`${out}/before-${gpu}.png`);
  const before = await r.fields();
  const t0 = now();
  await r.command('lua_src main.lua -');
  let sent = 0;
  for (let i = 0; i < hex.length; i += chunk) sent = (await r.command(`lua_src main.lua ${hex.slice(i, i + chunk)}`)).bytes;
  if (sent !== src.length) throw new Error(`the cart has ${sent} bytes of ${src.length}: a request was cut short (lower --chunk)`);
  const t1 = now();
  let reply, refused = null;
  try { reply = await r.command('lua_reload main.lua'); } catch (e) { refused = e.message; }
  const t2 = now();
  await r.step(1);
  await r.shot(`${out}/after-${gpu}${argv.includes('--bad') ? '-bad' : ''}.png`);
  const t3 = now();
  await r.step(60);
  const after = await r.fields();
  const keep = (f) => Object.fromEntries(['game.ticks', 'game.lanterns', 'game.hash', 'lua.errors', 'lua.frames'].map((k) => [k, f[k]]));
  console.log(JSON.stringify({ gpu, bytes: src.length, requests: Math.ceil(hex.length / chunk) + 2, send: +(t1 - t0).toFixed(1), reload: +(t2 - t1).toFixed(1),
    frame: +(t3 - t2).toFixed(1), total: +(t3 - t0).toFixed(1), relaunch: +relaunch.toFixed(1), reply, refused, before: keep(before), after: keep(after) }));
} finally { await r.close(); }
