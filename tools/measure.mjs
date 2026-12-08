// One timing measurement of a cart on romdev (frame op timing, every frame's values): the cart's CPU time and
// the GPU time a frame, and the time inside the game's own hooks (fixed_update and render) as the cart counts
// it: the Lua player's host.lua.us_frame, or the timed C build's host.game.us_frame (examples/lanterntrail-c-timed).
// Engine calls made from the hooks count on both sides, so Lua minus C is what Lua adds. Prints one JSON line;
// `ms` is the metric named by --metric: cpu (the default: the cart's CPU time a frame, median), cpu95, gpu, frame (CPU then
// GPU back to back, median), frame95, hooks, fixed (the tick hook alone); `metrics` has them all.
//
//   node tools/measure.mjs --cart <.wasc> [--lang lua|c|none] [--gpu webgpu|gl] [--preset high] [--frames 900]
//        [--window 600] [--metric <name>] [--commands 'a;b'] [--log <file.jsonl>] [--label <text>]
import { resolve } from 'node:path';
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const cart = resolve(opt('cart')), gpu = opt('gpu', 'webgpu'), preset = opt('preset', 'high'), lang = opt('lang', 'lua');
const frames = +opt('frames', 900), window = +opt('window', 600), metric = opt('metric', 'cpu');
const extra = (opt('commands', '') || '').split(';').map((s) => s.trim()).filter(Boolean);
const URL_BASE = process.env.ROMDEV_URL || (process.env.ROMDEV_PORT ? `http://127.0.0.1:${process.env.ROMDEV_PORT}` : 'http://127.0.0.1:7331');
const session = `cel-measure-${process.pid}-${Date.now().toString(36)}`;
async function post(tool, args) {
  const res = await fetch(`${URL_BASE}/tool/${tool}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-romdev-session': session }, body: JSON.stringify(args) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok || body?.isError || typeof body?.error === 'string') throw new Error(`romdev ${tool}: ${typeof body === 'string' ? body : JSON.stringify(body).slice(0, 1500)}`);
  return body;
}
const FRAME = lang === 'lua' ? 'host.lua.us_frame' : 'host.game.us_frame';
const FIELDS = lang === 'none' ? [] : lang === 'lua'
  ? [FRAME, 'host.lua.us_fixed', 'host.lua.us_render', 'host.lua.gc_us_last', 'host.lua.gc_us_max', 'lua.gc_steps', 'lua.alloc_frames', 'lua.heap_kb', 'lua.jit_compiled', 'lua.jit_specialized', 'lua.jit_on', 'lua.errors', 'game.hash', 'game.ticks']
  : [FRAME, 'host.game.us_fixed', 'host.game.us_render', 'game.hash', 'game.ticks'];
const commands = ['test_run', ...(preset === 'none' ? [] : [`quality ${preset}`]), 'pipeline', ...extra];
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const stat = (a) => (a && a.length ? { mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(4), p50: +q(a, 0.5).toFixed(4), p95: +q(a, 0.95).toFixed(4), max: +Math.max(...a).toFixed(4) } : null);
let out;
for (let attempt = 0; attempt < 4; attempt++) {
  const loaded = await post('loadMedia', { platform: 'wasmcart', path: cart, deterministicSeed: 1, deterministicStepMs: 1000 / 60,
    ...(process.env.CW_GPU_POWER ? { gpuPower: process.env.CW_GPU_POWER } : {}), wgpu: gpu === 'webgpu', ...(gpu === 'webgpu' ? { gpuTiming: true } : {}) });
  try {
    if (loaded.gpu !== gpu) throw new Error(`romdev ran the cart on ${loaded.gpu}, not ${gpu}`);
    const t = await post('frame', { op: 'timing', frames: window, warmup: frames - window - 1 - commands.length, window, commands, series: true,
      ...(FIELDS.length ? { debugFields: FIELDS } : {}) });
    const s = t.series || {};
    const col = (name) => (Array.isArray(s[name]) ? s[name] : Array.isArray(s) ? s.map((f) => f[name] ?? f.fields?.[name]).filter((v) => typeof v === 'number') : s.fields?.[name] || s.debugFields?.[name] || null);
    out = { cart: opt('cart'), gpu, seen: gpu === 'webgpu' ? loaded.gpuAdapter?.device || loaded.gpuAdapter?.description : loaded.glRenderer,
      cpu: stat(col('cpuMs')) || t.cpuMs, gpuMs: stat(col('gpuMs')) || t.gpuMs, wall: stat(col('wallMs')) || t.wallMs,
      noisy: !!(t.contention && t.contention.noisy) };
    if (FIELDS.length) {
      out.hooksUs = stat(col(FRAME));
      out.fixedUs = stat(col(FRAME.replace('us_frame', 'us_fixed')));
      out.renderUs = stat(col(FRAME.replace('us_frame', 'us_render')));
      if (lang === 'lua') out.gcUs = stat((col('host.lua.gc_us_last') || []).filter((v, i, a) => i === 0 || v !== a[i - 1]));
      out.fields = Object.fromEntries(Object.entries(t.fields || {}).filter(([k]) => k !== FRAME).map(([k, v]) => [k, v.last]));
    }
    if (!out.noisy) break;
    console.error(`measure: noisy (${(t.contention.reasons || []).join('; ')}), again`);
    await new Promise((r) => setTimeout(r, 3000));
  } finally {
    await post('host', { op: 'shutdown' }).catch(() => {});
  }
}
const M = { gpu: out.gpuMs?.p50, hooks: out.hooksUs && out.hooksUs.p50 / 1000, fixed: out.fixedUs && out.fixedUs.p50 / 1000, frame: out.wall?.p50, frame95: out.wall?.p95, cpu95: out.cpu?.p95, cpu: out.cpu?.p50 };
out.ms = M[metric];
out.metrics = Object.fromEntries(Object.entries(M).map(([k, v]) => [k, v == null ? null : +v.toFixed(4)]));
if (opt('log')) (await import('node:fs')).appendFileSync(resolve(opt('log')), JSON.stringify({ label: opt('label', lang), ...out }) + '\n');
console.log(JSON.stringify(out));
