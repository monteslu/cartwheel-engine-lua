// Which lines of a Lua game allocate, and where its long frames are: a cart on romdev, a span of frames looked at
// from inside (the player's debug request lua_eval runs the probe's Lua in the cart).
//
//   node tools/allocs.mjs <cart.wasc> [--gpu gl|webgpu] [--warmup 300] [--frames 60] [--env "K=V ..."] [--cmd "<request>"]...
//        [--top 25] [--long 3] [--series 600] [--json out/allocs.json]
//
// Two looks, in this order:
//   1. the frames' times (--series N frames after the commands): the Lua time of every frame (host.lua.us_render,
//      host.lua.us_fixed), the collector's step and how many functions the JIT had compiled, so a long frame can be
//      told apart: a frame whose render time is over --long ms is listed with what changed in it (functions compiled,
//      a collector step). Skipped with --series 0.
//   2. the allocations (after --warmup more frames, over --frames): a line hook in the cart adds every growth of the Lua
//      heap to the line that was running (the collector stopped meanwhile, so the heap only grows). Printed: the bytes
//      a frame allocates, and the lines that allocate most, as file:line with bytes a frame and how often.
// The hook switches compiled code off while it is set (the JIT never runs under a hook), so the times of look 2's
// frames mean nothing; look 1 is done first, on the cart as it runs.
// The probe's own tables are garbage to the player, which then steps the collector every frame of look 2; each step
// shrinks the Lua stack and its call records, and they grow back in the next frame: about 700 bytes at the first call
// of a tick and 36 bytes (one call record) where the calls go deepest. A game whose list shows only those allocates
// nothing itself: look 1's count of frames that allocated (taken without the probe) is the one to go by.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Romdev } from './lib/romdev.mjs';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const all = (n) => argv.flatMap((a, i) => (a === '--' + n ? [argv[i + 1]] : []));
if (!argv[0] || argv[0].startsWith('--')) { console.error('usage: node tools/allocs.mjs <cart.wasc> [--gpu gl|webgpu] [--warmup N] [--frames N] [--env "K=V ..."] [--cmd "<request>"]... [--top N] [--long ms] [--series N]'); process.exit(2); }
const cart = resolve(argv[0]), gpu = opt('gpu', 'gl'), warmup = +opt('warmup', 300), frames = +opt('frames', 60), top = +opt('top', 25), longMs = +opt('long', 3), seriesN = +opt('series', 600);
const hex = (s) => Buffer.from(s, 'utf8').toString('hex');

const START = `
local count, getinfo = collectgarbage, debug.getinfo
local S = { bytes = {}, hits = {}, total = 0, prev = "?" }
__allocs = S
collectgarbage("collect")
collectgarbage("stop")
local last = count("count")
debug.sethook(function()
  local d = count("count") - last
  if d > 0 then
    local k = S.prev
    S.bytes[k] = (S.bytes[k] or 0) + d
    S.hits[k] = (S.hits[k] or 0) + 1
    S.total = S.total + d
  end
  local i = getinfo(2, "Sl")
  S.prev = i.short_src .. ":" .. i.currentline
  last = count("count")
end, "l")
return "hooked"
`;
const STOP = `
debug.sethook()
collectgarbage("restart")
local S = __allocs
__allocs = nil
local keys = {}
for k in pairs(S.bytes) do keys[#keys + 1] = k end
table.sort(keys, function(a, b) if S.bytes[a] ~= S.bytes[b] then return S.bytes[a] > S.bytes[b] end return a < b end)
local out = { string.format("%.3f", S.total) }
for i = 1, math.min(#keys, ${top}) do out[#out + 1] = string.format("%s %.3f %d", keys[i], S.bytes[keys[i]], S.hits[keys[i]]) end
return table.concat(out, "|")
`;

const r = await Romdev.load({ cart, gpu, label: 'allocs' });
const result = { cart, gpu };
try {
  const cmds = [...(opt('env') ? [`env ${opt('env')}`] : []), ...all('cmd')];
  for (const c of cmds) {
    const rep = await r.command(c);
    if (!c.startsWith("env ")) console.log(`${c}: ${typeof rep === "string" ? rep : JSON.stringify(rep)}`);
  }
  if (seriesN > 0) {
    const fields = ['host.lua.us_render', 'host.lua.us_fixed', 'host.lua.gc_us_last', 'lua.jit_compiled', 'lua.jit_specialized', 'lua.alloc_frames', 'lua.gc_steps', 'lua.heap_kb', 'host.lua.jit_emit_us', 'host.lua.jit_link_us'];
    const t = await r.call('frame', { op: 'timing', frames: seriesN, warmup: 0, window: seriesN, series: true, debugFields: fields });
    r.frame += seriesN;
    const s = t.series || {};
    const col = (name) => (Array.isArray(s[name]) ? s[name] : Array.isArray(s) ? s.map((f) => f[name] ?? f.fields?.[name]) : s.fields?.[name] || s.debugFields?.[name] || []);
    const render = col('host.lua.us_render'), fixed = col('host.lua.us_fixed'), gc = col('host.lua.gc_us_last'), jc = col('lua.jit_compiled'), js = col('lua.jit_specialized'), af = col('lua.alloc_frames'), heap = col('lua.heap_kb'), je = col('host.lua.jit_emit_us'), jl = col('host.lua.jit_link_us');
    const sorted = [...render].sort((a, b) => a - b), med = sorted[sorted.length >> 1] || 0;
    const long = [];
    for (let i = 0; i < render.length; i++) {
      if (render[i] + (fixed[i] || 0) < longMs * 1000) continue;
      long.push({ frame: i, render_ms: +(render[i] / 1000).toFixed(2), fixed_ms: +((fixed[i] || 0) / 1000).toFixed(2), compiled: i ? jc[i] - jc[i - 1] : jc[i], specialized: i ? js[i] - js[i - 1] : js[i], jit_emit_ms: je.length ? +(((je[i] || 0) - (i ? je[i - 1] : 0)) / 1000).toFixed(2) : null, jit_link_ms: jl.length ? +(((jl[i] || 0) - (i ? jl[i - 1] : 0)) / 1000).toFixed(2) : null, gc_ms: +((gc[i] || 0) / 1000).toFixed(3), heap_kb: heap[i] });
    }
    const allocating = af.length ? af[af.length - 1] - af[0] : 0;
    result.series = { frames: render.length, render_ms_median: +(med / 1000).toFixed(3), render_ms_max: +((sorted[sorted.length - 1] || 0) / 1000).toFixed(2), long, allocating_frames: allocating, compiled_at_end: jc[jc.length - 1], specialized_at_end: js[js.length - 1] };
    console.log(`frames: ${render.length} timed, the render hook's median ${result.series.render_ms_median} ms, its longest ${result.series.render_ms_max} ms; ${allocating} of them allocated; ${jc[jc.length - 1]} functions compiled by the end (${js[js.length - 1]} specialized)`);
    for (const l of long) console.log(`  long frame ${l.frame}: render ${l.render_ms} ms, tick ${l.fixed_ms} ms; in it the JIT compiled ${l.compiled} function(s) and specialized ${l.specialized}${l.jit_emit_ms == null ? '' : ` (${l.jit_emit_ms} ms writing the modules, ${l.jit_link_ms} ms the host linking them)`}; collector step ${l.gc_ms} ms`);
    const end = await r.fields();
    if (end['host.lua.jit_max_us']) { result.series.jit = { emit_ms: +(end['host.lua.jit_emit_us'] / 1000).toFixed(2), link_ms: +(end['host.lua.jit_link_us'] / 1000).toFixed(2), longest_ms: +(end['host.lua.jit_max_us'] / 1000).toFixed(2), longest: String(end['host.lua.jit_max_fn'] || '') }; console.log(`  compiling so far: ${result.series.jit.emit_ms} ms writing modules, ${result.series.jit.link_ms} ms the host linking them; the longest single compile ${result.series.jit.longest_ms} ms: ${result.series.jit.longest}`); }
    if (!long.length) console.log(`  no frame's Lua time was over ${longMs} ms`);
  }
  await r.step(warmup);
  const started = await r.command(`lua_eval ${hex(START)}`);
  if (!/hooked/.test(JSON.stringify(started))) throw new Error(`the probe did not start: ${JSON.stringify(started)}`);
  await r.step(frames);
  const reply = await r.command(`lua_eval ${hex(STOP)}`);
  const text = typeof reply === 'string' ? reply : reply.result ?? reply.value ?? reply.text ?? JSON.stringify(reply);
  const parts = String(text).replace(/^"|"$/g, '').split('|');
  const total = +parts[0];
  result.allocs = { frames, kb_a_frame: +(total / frames).toFixed(4), lines: parts.slice(1).map((p) => { const [at, kb, hits] = p.split(' '); return { at, bytes_a_frame: +(+kb * 1024 / frames).toFixed(1), times_a_frame: +(+hits / frames).toFixed(2) }; }) };
  console.log(`allocations: ${(total * 1024 / frames).toFixed(0)} bytes a frame over ${frames} frames under the probe (compiled code off; about 700 bytes at a tick's first call and 36 bytes at the deepest calls are the stack and its call records growing back after the collector step the probe itself causes)`);
  for (const l of result.allocs.lines) console.log(`  ${l.at.padEnd(44)} ${String(l.bytes_a_frame).padStart(9)} bytes a frame, ${l.times_a_frame} times`);
} finally {
  await r.close();
}
if (opt('json')) { mkdirSync(dirname(resolve(opt('json'))), { recursive: true }); writeFileSync(resolve(opt('json')), JSON.stringify(result, null, 1)); }
