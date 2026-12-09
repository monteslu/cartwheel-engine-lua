// A reactive bot for a gate, written once as a generator and run either inside romdev (input({op:'policy'}): one
// request for the whole run) or, when it taps the pointer (the policy op takes pads only, romdev 0.159.0), here, one
// input({op:'sequence'}) with its fields a decision (never a step and a read, never a call a frame).
//
// The bot is source text (runs in romdev's sandbox: no imports, no I/O) that defines
//   function* main(A, f, R)   A: the gate's arguments (JSON), f: the first look ({field: value}), R: the result object
// and yields actions; each yield returns the look after the action:
//   { steps: [{ ports?: [pad, ...], pointer?: {x, y, left}, frames }], shot?: 'name', log?: any }
// A step without ports holds every pad released. Write results into R as it goes (a run cut short at maxFrames still
// returns what it had); `return` ends the run. Helpers the bot needs go in the same source (fn.toString()).
//
//   const { result, framesRun, calls } = await runBot(h, { src, args, fields, maxFrames, mode: 'policy' | 'local', shotDir })
import vm from 'node:vm';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { call } from './romdev.mjs';

/* the run loop in the sandbox: a step queue over the generator, a policy hold per step */
const WRAP = `
let __g = null, __q = [], __shot = null, __log;
const __R = (typeof A === 'object' && A && A.R) || {};
function __next(f) {
  for (;;) {
    const r = __g ? __g.next(f) : (__g = main(A, f, __R)).next();
    if (r.done) return null;
    const a = r.value || {};
    if (a.shot) __shot = a.shot;
    if (a.log !== undefined) __log = a.log;
    const steps = (a.steps || []).filter((s) => s.frames > 0);
    if (steps.length) return steps;
  }
}
return (f) => {
  if (!__q.length) {
    const q = __next(f);
    /* a shot asked for last is taken with the stop (the policy op shoots before it stops) */
    if (!q) { const out = { stop: true, result: __R }; if (__shot) { out.shot = true; out.log = { shot: __shot }; __shot = null; } return out; }
    __q = q;
  }
  const s = __q.shift();
  if (s.pointer) throw new Error('the bot tapped the pointer: run it with mode local (the policy op takes pads only)');
  const out = { ports: s.ports || [{}], hold: s.frames, result: __R };
  if (__shot) { out.shot = true; out.log = { shot: __shot }; __shot = null; }
  else if (__log !== undefined) { out.log = __log; }
  __log = undefined;
  return out;
}`;

export function policyScript(src, args) {
  return `(() => {\nconst A = ${JSON.stringify(args ?? {})};\n${src}\n${WRAP}\n})()`;
}

/** The debug field names a cart lists (one call): all of them, or those starting with `prefix`. */
export async function fieldNames(h, prefix = '') {
  return Object.keys(await h.state()).filter((k) => k.startsWith(prefix));
}

/**
 * Run a bot on the cart `h` (tests/lib/romdev.mjs openCart).
 * mode 'policy': inside romdev, one call. mode 'local': here, a call per action (a bot that uses the pointer).
 * Returns {result, framesRun, calls, stopped, logs}.
 */
export async function runBot(h, { src, args = {}, fields, maxFrames, mode = 'policy', shotDir = null, seed = 1, timeoutMs = 2000 }) {
  if (!Array.isArray(fields) || !fields.length) throw new Error('runBot: fields (the debug field names the bot reads) are required');
  if (!Number.isInteger(maxFrames) || maxFrames < 1) throw new Error('runBot: maxFrames is required');
  if (mode === 'policy') {
    const r = await call('input', {
      op: 'policy', script: policyScript(src, args), fields, maxFrames, seed, timeoutMs,
      ...(shotDir ? { shots: { dir: shotDir, prefix: 'bot' } } : {}),
    }, h.session, { timeoutMs: 600000 + maxFrames * 50 });
    /* name the shots the bot asked for: a shot's file carries the look it was taken at (look L = log of look L-1) */
    const logs = r.logs || [];
    for (const s of r.shots || []) {
      const m = /-look(\d+)\.png$/.exec(s.path), l = m && logs.find((x) => x.look === +m[1] - 1 && x.log && x.log.shot);
      if (l && shotDir) renameSync(s.path, join(shotDir, `${l.log.shot}.png`));
    }
    if (r.stopped && r.stopped.reason === 'paused') throw new Error(`runBot: the host stopped running frames (${JSON.stringify(r.stopped)})`);
    return { result: r.result || {}, framesRun: r.framesRun, calls: 1, stopped: r.stopped, logs: logs.filter((x) => !(x.log && x.log.shot)).map((x) => x.log), fields: r.fields };
  }
  /* local: the same generator, here; one sequence (its steps and the look after them) per action */
  const ctx = vm.createContext({});
  vm.runInContext(`const A = ${JSON.stringify(args)};\n${src}\nthis.__main = main;`, ctx);
  const R = args.R || {};
  const seq = async (steps) => {
    const r = await call('input', {
      op: 'sequence', fields,
      steps: steps.map((s) => ({ input: { ports: s.ports || [{}], ...(s.pointer ? { pointer: s.pointer } : {}) }, frames: s.frames })),
    }, h.session, { timeoutMs: 600000 });
    return r;
  };
  let calls = 1, framesRun = 0;
  let f = (await seq([{ frames: 0 }])).fields;
  const logs = [];
  const g = ctx.__main(args, f, R);
  let r = g.next();
  while (!r.done) {
    const a = r.value || {};
    if (a.shot && shotDir) { await call('frame', { op: 'screenshot', path: join(shotDir, `${a.shot}.png`) }, h.session); calls++; }
    if (a.log !== undefined) logs.push(a.log);
    const steps = (a.steps || []).filter((s) => s.frames > 0);
    if (steps.length) {
      f = (await seq(steps)).fields;
      calls++;
      framesRun += steps.reduce((n, s) => n + s.frames, 0);
      if (framesRun >= maxFrames) break;
    }
    r = g.next(f);
  }
  /* release the pads, as the policy run does */
  await seq([{ frames: 0 }]);
  return { result: R, framesRun, calls: calls + 1, stopped: r.done ? { reason: 'script' } : { reason: 'maxFrames' }, logs, fields: f };
}

/* Pad helpers for a bot's source (add PAD_SRC to it): a press is 2 frames released, 3 held, the rest released (the
 * old helpers' timeline: buttons on frames at+2..at+4 of a span of `frames`). */
export const PAD_SRC = `
const pad = (b) => { const p = {}; for (const x of (Array.isArray(b) ? b : [b])) p[x] = true; return p; };
const pressSteps = (b, frames = 8, port = 0) => { const on = [{}, {}, {}, {}].slice(0, port + 1); on[port] = pad(b); return [{ frames: 2 }, { ports: on, frames: 3 }, { frames: frames - 5 }]; };
const tapSteps = (x, y, frames = 8) => [{ pointer: { x, y, left: true }, frames: 2 }, { pointer: { x, y, left: false }, frames }];
`;

/**
 * A bot that uses the pointer, run in legs: in the policy op until it needs the pointer, that one play here, and on.
 * The bot's contract: its state lives in R (JSON); A.policy is true in a policy leg, where it returns (without R.done)
 * when its next play needs the pointer; A.once is true in a local leg, where it plays that one thing and returns; it
 * sets R.done when it has finished. Returns {R, fields (the last look), calls, legs}.
 */
export async function runLegs(h, { src, args = {}, fields, R = {}, maxFrames = 400000, shotDir = null, maxLegs = 400 }) {
  let last = null, calls = 0, legs = 0;
  for (; legs < maxLegs; legs++) {
    const r = await runBot(h, { src, args: { ...args, policy: true, once: false, R }, fields, maxFrames, shotDir });
    calls += r.calls; R = r.result; last = r.fields;
    if (r.stopped && r.stopped.reason === 'maxFrames') throw new Error(`runLegs: a policy leg used its whole frame budget (${maxFrames})`);
    if (R.done) break;
    const p = await runBot(h, { src, args: { ...args, policy: false, once: true, R }, fields, maxFrames: 20000, mode: 'local', shotDir });
    calls += p.calls; R = p.result; last = p.fields;
    if (R.done) break;
  }
  if (!R.done) throw new Error(`runLegs: the bot did not finish in ${maxLegs} legs`);
  return { R, fields: last, calls, legs };
}
