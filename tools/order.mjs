// Do Lua's addresses repeat? Runs a cart several times on each backend and, at given frames, asks the running game
// (lua_eval) for the order pairs() walks a table keyed by objects (tables, functions and node userdata made on the
// spot, and the scene's nodes) and for those objects' addresses, each folded to a number, next to game.hash and how
// far the Lua heap reaches. Prints one JSON line per run, then whether every run agreed.
//
//   node tools/order.mjs <cart.wasc> [--gpus gl,webgpu] [--runs 4] [--at 120,400,700] [--seed 1|none]
//        [--expect same|differ]
// --seed none loads the cart as a player's host does (no fixed seed: loading spreads over frames and threads); the
// game's own state is not comparable frame for frame then, so only the first frame of --at is probed, and game.hash
// is left out of the comparison.
// --expect same (the default): exit 1 unless all runs on all backends agree. --expect differ (a control build with
// Lua on the shared heap): exit 1 when they all agree.
import { resolve } from 'node:path';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const cart = resolve(argv[0]), gpus = opt('gpus', 'gl,webgpu').split(','), runs = +opt('runs', 4), seed = opt('seed', '1');
const at = opt('at', '120,400,700').split(',').map(Number).slice(0, seed === 'none' ? 1 : undefined), expect = opt('expect', 'same');
const PROBE = `
local keys, n = {}, 0
for i = 1, 300 do
  local k = i % 3 == 0 and function() return i end or {}
  keys[k] = i
end
local root = cw.tree_root(cw.scene_app_tree())
local function walk(node, depth)
  n = n + 1
  keys[node] = 1000 + n
  if depth < 3 then for c = 0, cw.node_child_count(node) - 1 do walk(cw.node_child(node, c), depth + 1) end end
end
walk(root, 0)
local order, addr, count = 0, 0, 0
for k, v in pairs(keys) do
  count = count + 1
  order = (order * 31 + v) % 2147483647
  addr = (addr * 31 + (tonumber(string.format("%p", k)) or 0)) % 2147483647
end
return string.format("%d %d %d %s", count, order, addr, string.format("%p", keys))`;
const hex = Buffer.from(PROBE).toString('hex');
const rows = [];
for (const gpu of gpus) for (let i = 0; i < runs; i++) {
  const r = await Romdev.load({ cart, gpu, label: 'order', seed: seed === 'none' ? null : +seed });
  const row = { gpu, run: i + 1, at: {} };
  try {
    for (const f of at) {
      await r.stepTo(f);
      const [count, order, addr, table] = String(await r.command(`lua_eval ${hex}`)).split(' ');
      const fl = await r.fields();
      row.at[f] = { count: +count, order: +order, addr: +addr, table, hash: fl['game.hash'], ticks: fl['game.ticks'], heap_kb: fl['lua.heap_kb'], arena_kb: fl['lua.arena_kb'], overflow: fl['lua.arena_overflow'] };
    }
  } finally { await r.close(); }
  rows.push(row);
  console.log(JSON.stringify(row));
}
const key = (row, what) => at.map((f) => what.map((w) => row.at[f][w]).join('/')).join(' ');
const distinct = (what, set = rows) => new Set(set.map((r) => key(r, what))).size;
const ORDER = ['count', 'order'], ADDR = ['addr', 'table'], GAME = seed === 'none' ? [] : ['hash', 'ticks'];
const line = (name, what) => `${name}: ${distinct(what)} distinct over ${rows.length} runs (${gpus.map((g) => `${g} ${distinct(what, rows.filter((r) => r.gpu === g))}`).join(', ')})`;
console.log(line('pairs order', ORDER));
console.log(line('addresses', ADDR));
if (GAME.length) console.log(line('game.hash and tick', GAME));
const same = distinct([...ORDER, ...ADDR, ...GAME]) === 1;
if (expect === 'same') console.log(same ? `ok   every run agrees: the order of pairs() over object keys, the addresses${GAME.length ? ' and game.hash' : ''} (${key(rows[0], [...ORDER, ...GAME])})` : 'FAIL runs differ');
else console.log(same ? 'FAIL control: Lua on the shared heap gave the same order and addresses in every run' : `ok   control: runs differ, as they must (pairs order ${distinct(ORDER)} distinct, addresses ${distinct(ADDR)} distinct)`);
process.exit((expect === 'same') === same ? 0 : 1);
