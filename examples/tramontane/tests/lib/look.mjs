// (from cartwheel-boardgames' tests/lib/look.mjs)
// A gate's fixed plays in ranges (tests/lib/romdev.mjs openCart): every press, tap or wait is ONE romdev request
// with its look (the debug fields after it) in the same reply, and a wait for a state is one input({op:'policy'})
// that looks every `every` frames inside romdev. Never a step and a read, never h.now() before a press.
//
//   const d = await looker(h, ['as.'], { strip: 'as.' });   // one request: the field names
//   let s = await d.press('south', 20);   // 3 released, 3 held, the rest released; s = the as.* fields, prefix cut
//   s = await d.tap(x, y, 12);            // pointer down 2 frames, up, `frames` more
//   s = await d.until('(s) => s.turn === 0', { every: 30, limit: 6000 });   // one request
//   d.F                                   // the last look, every field by its full name
import { call } from './romdev.mjs';

/* the old press helpers: tap(at + lead) held 3 frames, the timeline run to at + lead + after */
export const pressPlan = (buttons, after = 20, lead = 3, port = 0) => {
  const p = {};
  for (const b of Array.isArray(buttons) ? buttons : [buttons]) p[b] = true;
  const ports = [{}, {}, {}, {}].slice(0, port + 1);
  ports[port] = p;
  return [{ frames: lead }, { ports, frames: 3 }, { frames: Math.max(0, after - 3) }];
};
/* an old timeline relative to now ([[offset, buttons, len = 3]], run to `end`) as sequence steps */
export const timelinePlan = (taps, end) => {
  const steps = [];
  let cur = 0;
  for (const [o, b, len = 3] of [...taps].sort((p, q) => p[0] - q[0])) {
    if (o < cur) throw new Error(`timelinePlan: presses overlap at ${o}`);
    if (o > cur) steps.push({ frames: o - cur });
    const p = {};
    for (const x of Array.isArray(b) ? b : [b]) p[x] = true;
    steps.push({ ports: [p], frames: len });
    cur = o + len;
  }
  if (end > cur) steps.push({ frames: end - cur });
  return steps;
};
export const tapPlan =(x, y, frames = 12) => [{ pointer: { x, y, left: true }, frames: 2 }, { pointer: { x, y, left: false }, frames }];

/**
 * @param {object} h  an openCart host
 * @param {string[]} prefixes  the debug fields the gate reads (by name prefix)
 * @param {{strip?: string|string[], map?: Function}} o  how a look becomes the gate's state object: `strip` cuts a
 *   prefix (or the text up to the first dot for a list); `map` (a self-contained function of the fields) does it all
 */
export async function looker(h, prefixes, { strip = null, map = null } = {}) {
  const all = Object.keys(await h.state());
  const names = all.filter((k) => prefixes.some((p) => k.startsWith(p)) || k === 'cw.frame');
  const strips = strip == null ? [] : Array.isArray(strip) ? strip : [strip];
  /* the sandbox gets the same map (its source), so it must use nothing from outside */
  const mapSrc = map ? String(map) : `(F) => { const P = ${JSON.stringify(strips)}; const o = {}; for (const k in F) { const p = P.find((q) => k.startsWith(q)); if (p) o[k.slice(p.endsWith('.') ? p.length : k.indexOf('.') + 1)] = F[k]; } return o; }`;
  const mapFn = map || new Function(`return (${mapSrc});`)();
  const toSteps = (steps) => steps.map((s) => ({ input: { ports: s.ports || [{}], ...(s.pointer ? { pointer: s.pointer } : {}) }, frames: s.frames }));
  const d = {
    names, F: null, last: null, frames: 0,
    get s() { return mapFn(d.F); },
    /** one input sequence (steps [{ports?, pointer?, frames}]) and its look; extra: {stopWhen} */
    async seq(steps, extra = {}) {
      const n = steps.reduce((a, s) => a + s.frames, 0);
      const r = await call('input', { op: 'sequence', fields: names, steps: toSteps(steps.length ? steps : [{ frames: 0 }]), ...extra }, h.session, { timeoutMs: 600000 + n * 3000 });
      d.F = r.fields; d.last = r; d.frames += r.framesRun || 0;
      return d.s;
    },
    look: () => d.seq([{ frames: 0 }]),
    step: (n, stopWhen) => d.seq([{ frames: n }], stopWhen ? { stopWhen } : {}),
    press: (buttons, after = 20, lead = 3, port = 0) => d.seq(pressPlan(buttons, after, lead, port)),
    /** a fixed plan of presses: [[buttons, after, lead?], ...] in one request */
    presses: (list, lead = 3) => d.seq(list.flatMap(([b, after, l]) => pressPlan(b, after, l ?? lead))),
    tap: (x, y, frames = 12) => d.seq(tapPlan(x, y, frames)),
    /** the old h.timeline from now: [[offset, buttons, len = 3], ...] to `end` frames from now, in one request */
    plan: (taps, end) => d.seq(timelinePlan(taps, end)),
    /** the pointer resting at x, y (no press) for `frames` */
    hover: (x, y, frames = 6) => d.seq([{ pointer: { x, y, left: false }, frames }]),
    /**
     * Wait in romdev until cond(state, F, A) holds (looked at every `every` frames, the first look before any frame,
     * as the old step-and-read loops did), at most `limit` frames: one request. cond is a self-contained function
     * (or its source); A is passed to it as JSON. Returns the state at the end.
     */
    async until(cond, { every = 30, limit = 6000, args = {} } = {}) {
      const script = `(() => { const A = ${JSON.stringify(args)}; const map = ${mapSrc}; const cond = ${String(cond)};
        return (F) => (cond(map(F), F, A) ? { stop: true } : { ports: [{}], hold: ${every} }); })()`;
      const r = await call('input', { op: 'policy', script, fields: names, every, maxFrames: limit, timeoutMs: 2000 }, h.session, { timeoutMs: 600000 + limit * 50 });
      if (r.stopped && r.stopped.reason === 'paused') throw new Error(`until: the host stopped running frames (${JSON.stringify(r.stopped)})`);
      d.F = r.fields; d.last = r; d.frames += r.framesRun || 0;
      return d.s;
    },
    shot: (file) => h.shot(file),
  };
  return d;
}
