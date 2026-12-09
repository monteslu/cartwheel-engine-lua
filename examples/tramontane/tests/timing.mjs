// One timing measurement of a Tramontane cart on romdev (frame op timing, every frame's values): the frame (CPU then
// GPU back to back), the cart's CPU time, the GPU time, and the time inside the game's own hooks (fixed_update and
// render) as the cart counts it: the Lua player's host.lua.us_*, or the C build's host.game.us_* (its harness.c).
// Engine calls made from the hooks count on both sides, so Lua minus C is what Lua adds.
//
// Two runs (--scenario):
//   computers  the self-playing cart from its start: a Hard computer against a Normal one. A computer's turn is where
//              the game's own code works hardest (the engine's search calls the game's rules 6000 positions a tick
//              while it thinks), so the tick hook is reported as its median and as its worst: p95, p99, the longest,
//              and how many ticks of the window went over 2 ms and over a whole 120 Hz frame (8.33 ms).
//   person     a person's turn that nobody plays: the table, the HUD, the prompt bar and the tooltip of the wind under
//              the cursor with its close-up, every frame the same (the how-to-play card kept shut: TRAMONTANE_HELP=0).
//              What a frame costs when no computer is thinking.
// Each line also has the machine's CPU clock during the run (cpuMhz: the median and the lowest of the per-second
// medians over its CPUs), so a run a busy neighbour slowed can be told from a slow cart.
//
//   node tests/timing.mjs --build lua|c [--scenario computers|person] [--gpu webgpu|gl] [--preset high] [--frames N]
//        [--window N] [--metric frame] [--tree build-rel] [--log <file.jsonl>] [--label <text>]
// Prints one JSON line; `ms` is the metric named by --metric (frame, frame95, cpu, cpu95, gpu, hooks, hooks95, fixed,
// fixed95, fixedmax, render); `metrics` has them all, in milliseconds.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const build = opt('build', 'lua');
process.env.TM_BUILD = build;
if (opt('tree')) process.env.TM_TREE = opt('tree');
const { cartPath, call } = await import('./lib/romdev.mjs');
const scenario = opt('scenario', 'computers');
if (!['computers', 'person'].includes(scenario)) { console.error('--scenario computers|person'); process.exit(2); }
const person = scenario === 'person';
const gpu = opt('gpu', 'webgpu'), preset = opt('preset', 'high'), frames = +opt('frames', person ? 900 : 1500), window = +opt('window', person ? 600 : 1380), metric = opt('metric', 'frame');
const cart = opt('cart') ? resolve(opt('cart')) : cartPath(opt('app', person ? 'tramontane' : 'tramontane_auto'), build);
const session = `tm-timing-${build}-${process.pid}-${Date.now().toString(36)}`;
const P = build === 'lua' ? 'host.lua.' : 'host.game.';
const FIELDS = [P + 'us_frame', P + 'us_fixed', P + 'us_render', 'game.state_hash', 'game.ticks', 'game.ply', 'game.games', 'game.cpu_moves',
  ...(build === 'lua' ? ['host.lua.gc_us_total', 'host.lua.gc_us_max', 'lua.alloc_frames', 'lua.jit_compiled', 'lua.jit_failed', 'lua.jit_on', 'lua.errors', 'lua.heap_kb'] : [])];
const commands = [...(person ? ['env TRAMONTANE_SEATS=p:c1 TRAMONTANE_SEED=2026 TRAMONTANE_HELP=0'] : []), 'test_run', ...(preset === 'none' ? [] : [`quality ${preset}`])];
// the CPU clock, once a second: the median over the machine's CPUs
import { readFileSync } from 'node:fs';
const mhzNow = () => { const v = []; for (let c = 0; c < 256; c++) { try { v.push(+readFileSync(`/sys/devices/system/cpu/cpu${c}/cpufreq/scaling_cur_freq`, 'utf8') / 1000); } catch { break; } } v.sort((a, b) => a - b); return v.length ? v[v.length >> 1] : null; };
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const stat = (a) => (a && a.length ? { mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(4), p50: +q(a, 0.5).toFixed(4), p95: +q(a, 0.95).toFixed(4), p99: +q(a, 0.99).toFixed(4), max: +Math.max(...a).toFixed(4) } : null);
let out;
for (let attempt = 0; attempt < 4; attempt++) {
  const mhz = [], clock = setInterval(() => { const m = mhzNow(); if (m) mhz.push(m); }, 1000);
  const loaded = await call('loadMedia', { platform: 'wasmcart', path: cart, deterministicSeed: 1, deterministicStepMs: 1000 / 60,
    ...(process.env.CW_GPU_POWER ? { gpuPower: process.env.CW_GPU_POWER } : {}), wgpu: gpu === 'webgpu', ...(gpu === 'webgpu' ? { gpuTiming: true } : {}) }, session);
  try {
    if (loaded.gpu !== gpu) throw new Error(`romdev ran the cart on ${loaded.gpu}, not ${gpu}`);
    const t = await call('frame', { op: 'timing', frames: window, warmup: frames - window - 1 - commands.length, window, commands, series: true, debugFields: FIELDS }, session, { timeoutMs: 1500000 });
    const s = t.series || {};
    const col = (name) => (Array.isArray(s[name]) ? s[name] : Array.isArray(s) ? s.map((f) => f[name] ?? f.fields?.[name]).filter((v) => typeof v === 'number') : s.fields?.[name] || s.debugFields?.[name] || null);
    const fixed = col(P + 'us_fixed') || [];
    mhz.sort((a, b) => a - b);
    out = { build, scenario, cart, gpu, preset, frames, window, cpuMhz: mhz.length ? { median: Math.round(mhz[mhz.length >> 1]), min: Math.round(mhz[0]), samples: mhz.length } : null, seen: gpu === 'webgpu' ? loaded.gpuAdapter?.device || loaded.gpuAdapter?.description : loaded.glRenderer,
      cpu: stat(col('cpuMs')) || t.cpuMs, gpuMs: stat(col('gpuMs')) || t.gpuMs, wall: stat(col('wallMs')) || t.wallMs,
      hooksUs: stat(col(P + 'us_frame')), fixedUs: stat(fixed), renderUs: stat(col(P + 'us_render')),
      ticksOver2ms: fixed.filter((v) => v > 2000).length, ticksOver8ms: fixed.filter((v) => v > 8333).length,
      noisy: !!(t.contention && t.contention.noisy),
      fields: Object.fromEntries(Object.entries(t.fields || {}).filter(([k]) => !/us_(frame|fixed|render)$/.test(k)).map(([k, v]) => [k, v.last])) };
    if (build === 'lua' && out.fields['lua.errors']) throw new Error(`the Lua cart reports ${out.fields['lua.errors']} error(s)`);
    if (!out.noisy) break;
    console.error(`timing: noisy (${(t.contention.reasons || []).join('; ')}), again`);
    await new Promise((r) => setTimeout(r, 3000));
  } finally {
    clearInterval(clock);
    await call('host', { op: 'shutdown' }, session).catch(() => {});
  }
}
const ms = (v) => (v == null ? null : +(v / 1000).toFixed(4));
const M = { frame: out.wall?.p50, frame95: out.wall?.p95, framemax: out.wall?.max, cpu: out.cpu?.p50, cpu95: out.cpu?.p95, cpumax: out.cpu?.max, gpu: out.gpuMs?.p50,
  hooks: ms(out.hooksUs?.p50), hooks95: ms(out.hooksUs?.p95), hooksmax: ms(out.hooksUs?.max), fixed: ms(out.fixedUs?.p50), fixed95: ms(out.fixedUs?.p95), fixed99: ms(out.fixedUs?.p99),
  fixedmax: ms(out.fixedUs?.max), fixedmean: ms(out.fixedUs?.mean), render: ms(out.renderUs?.p50), render95: ms(out.renderUs?.p95) };
out.ms = M[metric];
out.metrics = Object.fromEntries(Object.entries(M).map(([k, v]) => [k, v == null ? null : +(+v).toFixed(4)]));
if (opt('log')) { mkdirSync(dirname(resolve(opt('log'))), { recursive: true }); appendFileSync(resolve(opt('log')), JSON.stringify({ label: opt('label', build), ...out }) + '\n'); }
console.log(JSON.stringify(out));
