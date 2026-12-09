// romdev for Tramontane's checks (cartwheel-boardgames' tests/lib/romdev.mjs, with this repository's two builds): a
// cart loaded on a romdev server's HTTP tool route (ROMDEV_URL, else 127.0.0.1:7331; POST /tool/<name>, one session a
// host), driven in ranges only: one frame step or one input timeline a span, never a call a frame (the server is
// shared). At most two hosts at once.
//
//   const h = await openCart('tramontane_auto', { gpu: 'gl' | 'webgpu' });
//   await h.step(600); await h.read('game.ply'); await h.command('setup moves'); await h.close();
//
// Which build: TM_BUILD=lua (default: examples/tramontane, the Lua port packed onto the player) or c
// (examples/tramontane-c, the C game); TM_TREE names the build tree (build, or build-rel for release carts). The
// apps have the same names in both (tramontane, tramontane_auto), so every check runs either.
import { request as httpRequest } from 'node:http';
import { join, resolve, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..'); // examples/tramontane
export const BUILD = process.env.TM_BUILD === 'c' ? 'c' : 'lua';
export const TREE = process.env.TM_TREE || 'build';
/** the project directory of a build (its carts are in <dir>/<tree>/cart-wgpu/carts) */
export const projectDir = (build = BUILD) => (build === 'c' ? resolve(ROOT, '../tramontane-c') : ROOT);
export const cartPath = (app, build = BUILD) => join(projectDir(build), TREE, 'cart-wgpu', 'carts', `${app}.wasc`);
/** the engine SDK's tools (check-prompts, check-text, flash-check, the gate runner beside them) */
export const sdkTools = () => resolve(ROOT, '../../deps/cartwheel-sdk/linux-x64/tools');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the server: ROMDEV_URL (the pool sets it per lane; one host can run a romdev per GPU), or ROMDEV_PORT, else 127.0.0.1:7331
const ROMDEV = new URL(process.env.ROMDEV_URL || `http://127.0.0.1:${process.env.ROMDEV_PORT || 7331}`);
function post(tool, args, session, timeoutMs) {
  const body = JSON.stringify(args || {});
  return new Promise((res, rej) => {
    const req = httpRequest({ host: ROMDEV.hostname, port: +ROMDEV.port || 80, path: `/tool/${tool}`, method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-romdev-session': session } }, (r) => {
      let data = '';
      r.setEncoding('utf8');
      r.on('data', (c) => { data += c; });
      r.on('end', () => res({ status: r.statusCode, data }));
    });
    const timer = setTimeout(() => req.destroy(new Error(`romdev ${tool}: no reply in ${timeoutMs} ms`)), timeoutMs);
    req.on('error', (e) => { clearTimeout(timer); rej(e); });
    req.on('close', () => clearTimeout(timer));
    req.end(body);
  });
}

export class RomdevError extends Error {}

// Feedback for whoever runs a gate: every call is counted and the count printed when the run ends (romdev calls: N),
// and romdev's floodWarning (a session looping small calls instead of ranges or the policy op) is printed once, on stderr.
let calls = 0, warned = false;
export const romdevCalls = () => calls;
process.on("exit", () => { if (calls) process.stderr.write(`romdev calls: ${calls}\n`); });
function flood(body) {
  if (warned || !body || typeof body !== "object") return;
  let w = body.floodWarning;
  if (!w && Array.isArray(body.content)) { const t = body.content.find((c) => c.type === "text" && /^note: this session made/.test(c.text)); w = t && t.text; }
  if (w) { warned = true; process.stderr.write(`romdev: ${w}\n`); }
}

export async function call(tool, args, session, { timeoutMs = 600000 } = {}) {
  calls++;
  const r = await post(tool, args, session, timeoutMs);
  let body = r.data;
  try { body = JSON.parse(r.data); } catch { /* text */ }
  flood(body);
  if (body && Array.isArray(body.content)) {
    const t = body.content.find((c) => c.type === 'text');
    if (body.isError) throw new RomdevError(`romdev ${tool} ${JSON.stringify(args).slice(0, 200)}: ${t ? t.text : JSON.stringify(body)}`);
    try { return JSON.parse(t.text); } catch { return t ? t.text : body; }
  }
  if (r.status !== 200 || (body && (body.isError || body.error))) throw new RomdevError(`romdev ${tool} ${JSON.stringify(args).slice(0, 200)}: http ${r.status} ${typeof body === 'string' ? body : JSON.stringify(body).slice(0, 2000)}`);
  return body;
}

let seq = 0;
let luaErrors = 0;
/** Lua errors seen by every host closed so far (a check adds it to its failures) */
export const luaErrorCount = () => luaErrors;
const STEP_MAX = 300;
// A cart on its own host (seed null: a load on the real clock). gpu 'gl' loads it as a host without WebGPU (the dual
// cart runs on GL there), 'webgpu' on WebGPU.
export async function openCart(app, { gpu = 'gl', seed = 1, tag = '', load = {}, build = BUILD } = {}) {
  const path = cartPath(app, build);
  if (!existsSync(path)) throw new Error(`no ${path}: build it (./build.sh at the repository's top)`);
  const session = `tm-${build}-${tag || app}-${process.pid}-${++seq}`;
  const loaded = await call('loadMedia', { platform: 'wasmcart', path, ...(process.env.CW_GPU_POWER ? { gpuPower: process.env.CW_GPU_POWER } : {}), wgpu: gpu === 'webgpu', ...(seed === null ? {} : { deterministicSeed: seed }), ...load }, session);
  const got = loaded && loaded.gpu;
  if (gpu === 'webgpu' && got !== 'webgpu') { await call('host', { op: 'shutdown' }, session).catch(() => {}); throw new Error(`romdev: ${app} asked for WebGPU and runs on ${got}`); }
  if (gpu === 'gl' && got && got !== 'gl') { await call('host', { op: 'shutdown' }, session).catch(() => {}); throw new Error(`romdev: ${app} asked for GL and runs on ${got}`); }
  let frame = 1; // the load runs frame 1
  const h = {
    session, app, gpu: got, loaded, build,
    get frame() { return frame; },
    // n frames in calls of at most STEP_MAX: a range, never a call a frame; a WebGPU frame can take most of a second on a
    // loaded machine, and romdev evicts a host whose last call began ten minutes ago, even while that call still runs
    async step(n) {
      while (n > 0) {
        const k = Math.min(n, STEP_MAX);
        await call('frame', { op: 'step', frames: k }, session, { timeoutMs: 600000 + k * 3000 });
        frame += k, n -= k;
      }
    },
    // one schedule on absolute frames ([{frame, buttons|button, until}]), then the frames up to `to` stepped in one call
    async timeline(entries, to) { /* the timeline call runs the frames itself, through untilFrame */
      await call('input', { op: 'timeline', timeline: entries, untilFrame: to }, session, { timeoutMs: 600000 + (to - frame) * 3000 });
      frame = to;
    },
    // a schedule of presses on absolute frames ([{frame, buttons, until}]) played up to frame `to`: the presses that begin
    // in that span in one timeline call, or a plain step when none does
    async schedule(entries, to) {
      const mine = entries.filter((e) => e.frame >= frame && e.frame < to);
      if (mine.length) await h.timeline(mine, to);
      else if (to > frame) await h.step(to - frame);
    },
    async now() { frame = (await h.state())['cw.frame']; return frame; },
    async command(text, maxFrames = 8) {
      const r = await call('wasm', { op: 'command', text, maxFrames }, session);
      frame += (r && r.framesRun) || 1;
      const reply = r && 'reply' in r ? r.reply : r;
      if (reply && reply.error) throw new RomdevError(`${app}: ${text}: ${reply.error}`);
      return reply;
    },
    async read(name) { const r = await call('wasm', { op: 'read', name }, session); return r && (r.value ?? r.values ?? r.decoded ?? r); },
    async state() {
      const st = await call('wasm', { op: 'debugState' }, session);
      const o = {};
      for (const f of st.fields || []) o[f.name] = f.values ?? f.value;
      return o;
    },
    // frame({op:'timing'}): a span of frames timed in one call (wall, CPU in the frame call, GPU; romdev 0.153.0+)
    async timing(args) {
      const r = await call('frame', { op: 'timing', ...args }, session, { timeoutMs: 900000 });
      frame += (args.warmup || 0) + (args.frames || 0);
      return r;
    },
    async events() { return call('wasm', { op: 'events' }, session); },
    async shot(file) { return call('frame', { op: 'screenshot', path: resolve(file) }, session); },
    // (a Lua cart that hit an error keeps running on its old code and says so on screen: a check that only reads the
    // game's fields would not see it, so every host of the Lua build is asked before it goes, and an error fails the run)
    async close() {
      if (build === 'lua') {
        const st = await call('wasm', { op: 'debugState' }, session).catch(() => null);
        const n = st && (st.fields || []).find((f) => f.name === 'lua.errors');
        if (n && (n.value ?? 0) > 0) {
          const last = await call('wasm', { op: 'command', text: 'lua_errors' }, session).catch((e) => ({ reply: e.message }));
          console.log(`FAIL ${app} (${got}): the Lua cart reports ${n.value} error(s): ${JSON.stringify(last.reply ?? last).slice(0, 600)}`);
          process.exitCode = 1;
          luaErrors += n.value;
        }
      }
      await call('host', { op: 'shutdown' }, session).catch(() => {});
    },
  };
  return h;
}

// Run tasks (async functions) at most n at a time, results in order.
export async function inPairs(tasks, n = 2) {
  const out = new Array(tasks.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, async () => {
    while (next < tasks.length) { const i = next++; out[i] = await tasks[i](); }
  }));
  return out;
}

// The --gpu option of a gate: 'gl', 'webgpu' or both (the default)
export function gpusArg(argv = process.argv) {
  const i = argv.indexOf('--gpu');
  return i >= 0 ? argv[i + 1].split(',') : ['gl', 'webgpu'];
}
