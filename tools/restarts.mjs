// Does a level restart leave anything behind? Runs a Lantern Trail cart (the autopilot build), starts the level
// again N times (the game's own start(), a second apart, the game playing in between) and reads the Lua heap after a full
// collection every --every restarts, with the number of signal connections holding a Lua function (lua.signals, when
// the player has it). Prints one JSON line per reading, then the growth per restart over the second half (the first
// restarts also warm caches, so the tail is what a leak looks like).
//
//   node tools/restarts.mjs <cart.wasc> [--gpu gl|webgpu] [--restarts 50] [--every 10] [--max-bytes <n>] [--min-bytes <n>]
// --max-bytes: exit 1 when the heap grows more than this per restart (the check); --min-bytes: exit 1 when it
// grows less (a control build that keeps every callback must leak).
import { resolve } from 'node:path';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const N = +opt('restarts', 50), every = +opt('every', 10), gpu = opt('gpu', 'gl');
const hex = Buffer.from('persist.game.start(1) return "ok"').toString('hex');
const r = await Romdev.load({ cart: resolve(argv[0]), gpu, label: 'restarts' });
const rows = [];
try {
  await r.step(240);
  const read = async (n) => {
    const g = await r.command('lua_gc collect');
    const f = await r.fields();
    const row = { restarts: n, heap_bytes: g.heap_bytes ?? Math.round(g.heap_kb * 1024), signals: f['lua.signals'] ?? null, arena_kb: f['lua.arena_kb'] ?? null, errors: f['lua.errors'], ticks: f['game.ticks'] };
    rows.push(row);
    console.log(JSON.stringify(row));
  };
  await read(0);
  for (let n = 1; n <= N; n++) {
    await r.command(`lua_eval ${hex}`);
    await r.step(59);
    if (n % every === 0) await read(n);
  }
} finally { await r.close(); }
const half = rows.find((x) => x.restarts >= N / 2), last = rows[rows.length - 1];
const per = (last.heap_bytes - half.heap_bytes) / (last.restarts - half.restarts);
console.log(`heap after a full collection: ${rows[0].heap_bytes} bytes before, ${last.heap_bytes} after ${N} restarts; ${per.toFixed(1)} bytes a restart over the last ${last.restarts - half.restarts}; connections holding a function: ${rows[0].signals} then ${last.signals}`);
let bad = last.errors ? 1 : 0;
if (opt('max-bytes') !== undefined && per > +opt('max-bytes')) { bad = 1; console.log(`FAIL the heap grows ${per.toFixed(1)} bytes a restart (at most ${opt('max-bytes')})`); }
if (opt('min-bytes') !== undefined && per < +opt('min-bytes')) { bad = 1; console.log(`FAIL control: the heap grows only ${per.toFixed(1)} bytes a restart (a build that keeps every callback must grow by ${opt('min-bytes')} or more)`); }
if (!bad) console.log('ok');
process.exit(bad);
