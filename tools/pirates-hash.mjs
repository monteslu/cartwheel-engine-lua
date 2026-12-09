// Pirates in C and in Lua, tick for tick: runs each cart through romdev to the frames of --at under one pad
// schedule and prints a JSON line per cart with the simulation's debug fields at each frame (pirates.hash,
// pirates.ripples, pirates.tick, pirates.pos and what explains a difference; the Lua counters when the cart has
// them). With --same every cart must give the first cart's hash, ripples, tick and positions at every frame
// (exit 1 otherwise, naming the first frame that differs); with --differ the LAST cart must disagree with the
// first somewhere (a control that must fail: exit 1 when it agrees).
//
//   node tools/pirates-hash.mjs <cart.wasc>... [--gpu gl|webgpu] [--at 120,600,1800,3600,7200]
//        [--schedule none|race|voyage] [--fields <regex>] [--same] [--differ]
//
// Schedules (romdev holds buttons, no stick axes: the d-pad steers and the shoulders fire):
//   none    no input: the auto carts, or the title
//   race    pad 0 picks the Treasure Race on the title (mode right, start), then sails: turns, sail up and down,
//           both broadsides (and both at once), dock and the three upgrade buttons, in a pattern that repeats
//   voyage  pad 1 joins on the title, pad 0 starts a Cooperative Voyage and sails the same pattern; pad 1 stays
//           idle (its captain goes to the autopilot after twenty seconds)
import { resolve } from 'node:path';
import { Romdev } from './lib/romdev.mjs';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const VALUED = ['gpu', 'at', 'schedule', 'fields'];
const carts = argv.filter((a, i) => !a.startsWith('--') && !VALUED.includes((argv[i - 1] || '').slice(2)));
const at = opt('at', '120,600,1800,3600,7200').split(',').map(Number).sort((a, b) => a - b);
const gpu = opt('gpu', 'gl'), schedule = opt('schedule', 'none');
const re = new RegExp(opt('fields', '^(pirates\\.(hash|ripples|tick|pos|state|mode|humans|autopilot|shots|goods|bank|held|hp|eruptions|rock_impacts|winner)|lua\\.(frames|alloc_frames|errors|error|jit_compiled|jit_failed|jit_rejected|jit_bails))$'));
if (!carts.length || !['none', 'race', 'voyage'].includes(schedule)) {
  console.error('usage: node tools/pirates-hash.mjs <cart.wasc>... [--gpu gl|webgpu] [--at 120,600,...] [--schedule none|race|voyage] [--same] [--differ]');
  process.exit(2);
}

/** the schedule as segments [{ pads: [{ buttons }, ...], frames }], long enough for the last frame of --at */
function segments(last) {
  const seg = (frames, a = [], b = []) => ({ pads: [{ buttons: a }, { buttons: b }], frames });
  if (schedule === 'none') return [seg(last)];
  const out = [seg(59)];
  if (schedule === 'race') out.push(seg(2, ['r']), seg(4), seg(2, ['start']));
  else out.push(seg(2, [], ['start']), seg(4), seg(2, ['start']));
  const pattern = [
    seg(120, ['up']), seg(60, ['up', 'left']), seg(90, ['up', 'right']), seg(10, ['up', 'l']), seg(50, ['up']),
    seg(10, ['up', 'r']), seg(70, ['up', 'left']), seg(10, ['up', 'l', 'r']), seg(2, ['south']), seg(8),
    seg(40, ['down']), seg(60, ['up', 'right', 'r']), seg(2, ['west']), seg(2, ['north']), seg(2, ['east']),
    seg(134, ['up']), seg(45, ['left']), seg(3, ['south', 'up']), seg(97, ['up', 'right']), seg(25, ['down', 'left', 'l']),
  ];
  for (let n = out.reduce((s, x) => s + x.frames, 0), i = 0; n < last; n += pattern[i % pattern.length].frames, i++) out.push(pattern[i % pattern.length]);
  return out;
}

const rows = [];
for (const c of carts) {
  const r = await Romdev.load({ cart: resolve(c), gpu, label: 'pirates-hash' });
  const row = { cart: c, gpu, schedule, frames: {} };
  try {
    const todo = segments(at[at.length - 1]).map((s) => ({ ...s }));
    for (const f of at) {
      const range = [];
      let need = f - r.frame;
      while (need > 0 && todo.length) {
        const s = todo[0], k = Math.min(need, s.frames);
        range.push({ pads: s.pads, frames: k });
        s.frames -= k; need -= k;
        if (!s.frames) todo.shift();
      }
      // one request for the whole range (in parts of at most 40 segments)
      for (let i = 0; i < range.length; i += 40) await r.run(range.slice(i, i + 40));
      row.frames[f] = Object.fromEntries(Object.entries(await r.fields()).filter(([k]) => re.test(k)));
    }
  } finally { await r.close(); }
  rows.push(row);
  console.log(JSON.stringify(row));
}

const KEYS = ['pirates.hash', 'pirates.ripples', 'pirates.tick', 'pirates.pos'];
const key = (row, f) => KEYS.map((k) => JSON.stringify(row.frames[f][k])).join(' ');
const firstDifference = (row) => at.find((f) => key(row, f) !== key(rows[0], f));
let bad = 0;
const control = argv.includes('--differ');
if (argv.includes('--same')) {
  for (const row of rows.slice(1, control ? -1 : undefined)) {
    const f = firstDifference(row);
    if (f !== undefined) { bad++; console.log(`FAIL ${row.cart}: at frame ${f} ${key(row, f)} is not ${rows[0].cart}'s ${key(rows[0], f)}`); }
  }
  if (!bad) console.log(`ok   ${rows.length - (control ? 1 : 0)} carts, the same hash, ripples, tick and positions at frames ${at.join(', ')} on ${gpu} (${schedule}): ${at.map((f) => rows[0].frames[f]['pirates.hash']).join(' ')}`);
}
if (control) {
  const last = rows[rows.length - 1], f = firstDifference(last);
  if (f === undefined) { bad++; console.log(`FAIL control: ${last.cart} gives the same numbers as ${rows[0].cart}`); }
  else console.log(`ok   control: ${last.cart} differs from ${rows[0].cart} from frame ${f}, as it must (${key(last, f)})`);
}
process.exit(bad ? 1 : 0);
