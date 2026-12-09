// The dev loop's promises, checked in the cart through romdev on GL and WebGPU, with the autopilot playing
// (tools/dev.mjs sends files the same way: tools/lib/hosts.mjs).
//
//   state     a reload in the middle of a game leaves it where it was: the player's position, the lanterns
//             found and the timer are those of a run that was never reloaded, at the reload and 200 frames on
//             (game.hash folds every position and counter, every tick).
//             CONTROL: the same reload of a main.lua that keeps its state in a local instead of `persist`
//             loses the game, and the comparison must say so.
//   modules   a file's own locals start again, `persist` goes on, and the nodes of a node type written in Lua
//             (cw.node_type) follow the new functions with their `self` kept.
//             CONTROL: a counter kept in `persist` does not start again, and the check of the local must say so.
//   errors    a file that does not compile, and code that fails while running, are shown on screen (the panel:
//             its contrast is measured from the picture, 4.5:1 at least) and logged with file and line; the old
//             code keeps running (the timer goes on); the next good save clears the panel.
//             CONTROL: the pictures before the error and after the fix must not have the panel.
//
//   node tests/devloop.mjs [--gpu gl|webgpu]
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Romdev, project, sdkTools } from './lib/romdev.mjs';
import { inboxParts } from '../../../tools/lib/hosts.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const GPUS = argv.includes('--gpu') ? [argv[argv.indexOf('--gpu') + 1]] : ['gl', 'webgpu'];
const { autoCart } = project(ROOT);
const { readImage } = await import(pathToFileURL(join(sdkTools(ROOT), 'lib/png.mjs')));
const OUT = join(ROOT, 'out/devloop');
mkdirSync(OUT, { recursive: true });
const MAIN = readFileSync(join(ROOT, 'main.lua'), 'utf8');
const AT = 300, ON = 200; // the reload's frame, and how far on the runs are compared

let failed = 0;
const ok = (gpu, what) => console.log(`ok   devloop ${what} (${gpu})`);
const fail = (gpu, what) => { console.log(`FAIL devloop ${what} (${gpu})`); failed++; };
const must = (s, a, b) => { if (!s.includes(a)) throw new Error(`main.lua no longer has ${JSON.stringify(a)}: update tests/devloop.mjs`); return s.replace(a, b); };

/** files in, every file again: { ok, reply | error } (one frame runs) */
async function push(r, files) {
  for (const part of inboxParts(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text) }))))
    await r.call('wasm', { op: 'write', name: 'host.lua.inbox', base64: part.toString('base64') });
  try { return { ok: true, reply: await r.command('lua_reload') }; } catch (e) { return { ok: false, error: e.message }; }
}
const evalLua = (r, src) => r.command(`lua_eval ${Buffer.from(src).toString('hex')}`);
const where = (r) => evalLua(r, 'local G = persist.game.G; local x, y, z = cw.node3d_position(G.player[1]); return string.format("%.4f %.4f %.4f", x, y, z)');
const state = async (r) => { const f = await r.fields(); return { ticks: f['game.ticks'], lanterns: f['game.lanterns'], hash: f['game.hash'], pos: await where(r) }; };
const same = (a, b) => a.ticks === b.ticks && a.lanterns === b.lanterns && a.hash === b.hash && a.pos === b.pos;
const show = (s) => `tick ${s.ticks}, ${s.lanterns} lantern(s), at ${s.pos}, hash ${s.hash}`;

/** the error panel in a picture: the share of its band that is the panel's dark, and the contrast of the
 * lightest text pixel against the darkest panel pixel (WCAG: (L1 + 0.05) / (L2 + 0.05)) */
function panel(file) {
  const img = readImage(file);
  const size = Math.max(14, img.h * 0.032), pad = size * 0.75;
  const lum = (i) => {
    const c = [0, 1, 2].map((k) => { const v = img.rgba[i + k] / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  let dark = 0, n = 0, lo = 1, hi = 0;
  for (let y = Math.round(pad * 1.5); y < Math.round(pad * 2 + size * 2.6); y++)
    for (let x = Math.round(pad * 3); x < Math.round(img.w * 0.6); x++) {
      const l = lum((y * img.w + x) * 4);
      n++;
      if (l < 0.02) dark++;
      lo = Math.min(lo, l), hi = Math.max(hi, l);
    }
  return { share: dark / n, contrast: (hi + 0.05) / (lo + 0.05), seen: dark / n > 0.5 && hi > 0.5 };
}

const PROBE = (step, keep) => `
-- a module the check sends: a node type in Lua, a local and a persisted counter
local cw = cw
local calls = ${keep ? '(persist.probe and persist.probe.kept) or 0' : '0'}  -- this file's own local
persist.probe = persist.probe or { calls = 0, loads = 0, nodes = {} }
local P = persist.probe
P.loads = P.loads + 1
P.cells = P.cells or { loads = cw.debug_field("probe.loads", "i32"), calls_local = cw.debug_field("probe.calls_local", "i32"),
  calls_persist = cw.debug_field("probe.calls_persist", "i32"), self_sum = cw.debug_field("probe.self_sum", "i32") }
cw.debug_set(P.cells.loads, P.loads)
cw.node_type("Bobber", "Node", {
  fixed_update = function(self)
    calls = calls + 1
    P.kept = calls
    P.calls = P.calls + 1
    self.n = (self.n or 0) + ${step}
    local sum = 0
    for i = 1, #P.nodes do sum = sum + (cw.node_self(P.nodes[i]).n or 0) end
    cw.debug_set(P.cells.calls_local, calls)
    cw.debug_set(P.cells.calls_persist, P.calls)
    cw.debug_set(P.cells.self_sum, sum)
  end,
})
if #P.nodes == 0 then
  for i = 1, 3 do
    P.nodes[i] = cw.node_new("Bobber", "bob" .. i)
    cw.node_add_child(cw.tree_root(cw.scene_app_tree()), P.nodes[i])
  end
end
return true
`;

for (const gpu of GPUS) {
  // ---- state: a run never reloaded, then the same run reloaded at AT
  let ref;
  {
    const r = await Romdev.load({ cart: autoCart, gpu, label: 'devloop' });
    try {
      await r.stepTo(AT);
      const a = await state(r);
      await r.stepTo(AT + ON);
      ref = { at: a, on: await state(r) };
    } finally { await r.close(); }
  }
  if (!(ref.at.lanterns >= 1 && ref.at.ticks > 100)) { fail(gpu, `state: by frame ${AT} the autopilot has ${show(ref.at)}: nothing to keep, move the reload`); continue; }
  for (const control of [false, true]) {
    const r = await Romdev.load({ cart: autoCart, gpu, label: 'devloop' });
    try {
      await r.stepTo(AT - 1);
      let src = must(MAIN, '"find the lantern"', '"FIND THE LANTERN (edited)"');
      if (control) src = must(src, 'local S = persist.game\n', 'local S = nil -- the control: state in a local\n');
      const p = await push(r, { 'main.lua': src }); // the request runs frame AT
      if (!p.ok) { fail(gpu, `state: the reload was refused: ${p.error}`); continue; }
      const a = await state(r);
      await r.shot(join(OUT, `state-${control ? 'control-' : ''}${gpu}.png`));
      await r.stepTo(AT + ON);
      const b = await state(r);
      const kept = same(a, ref.at) && same(b, ref.on);
      if (control) {
        if (kept) fail(gpu, 'state control: a main.lua that keeps its state in a local was reloaded and the game went on as if nothing happened: the check cannot see lost state');
        else ok(gpu, `state control: state kept in a local is lost by the reload (${show(a)}), as it must be`);
      } else if (kept) ok(gpu, `state: reloaded at frame ${AT} (generation ${p.reply.generation}, ${Math.round(p.reply.us / 1000)} ms in the cart): ${show(a)}; ${ON} frames on ${show(b)}: the run that was never reloaded, exactly`);
      else fail(gpu, `state: reloaded at frame ${AT}: ${show(a)} then ${show(b)}; never reloaded: ${show(ref.at)} then ${show(ref.on)}`);
    } finally { await r.close(); }
  }

  // ---- modules: locals start again, persist goes on, node types follow the new code
  for (const control of [false, true]) {
    const r = await Romdev.load({ cart: autoCart, gpu, label: 'devloop' });
    try {
      await r.stepTo(100);
      const withProbe = MAIN + '\nrequire "devprobe"\n';
      let p = await push(r, { 'main.lua': withProbe, 'devprobe.lua': PROBE(1, control) });
      if (!p.ok) { fail(gpu, `modules: the first version was refused: ${p.error}`); continue; }
      await r.step(40);
      const a = await r.fields();
      p = await push(r, { 'devprobe.lua': PROBE(10, control) });
      if (!p.ok) { fail(gpu, `modules: the second version was refused: ${p.error}`); continue; }
      await r.step(40);
      const b = await r.fields();
      const v = (f, k) => f[`probe.${k}`];
      const since = v(b, 'calls_persist') - v(a, 'calls_persist'); // calls made by the new code
      const reset = v(b, 'calls_local') === since, went_on = v(a, 'calls_persist') > 90 && since > 90;
      const follows = v(b, 'self_sum') === v(a, 'self_sum') + since * 10 && v(a, 'self_sum') === v(a, 'calls_persist');
      const line = `first version: ${v(a, 'calls_persist')} calls, self sum ${v(a, 'self_sum')}; after the reload: ${since} more calls, the file's local counts ${v(b, 'calls_local')}, persist ${v(b, 'calls_persist')}, self sum ${v(b, 'self_sum')}, loads ${v(b, 'loads')}`;
      if (control) {
        if (reset) fail(gpu, `modules control: a counter kept in persist read as a local that started again: the check cannot tell (${line})`);
        else ok(gpu, 'modules control: a counter kept in persist does not start again, and the check says so');
      } else if (reset && went_on && follows && v(b, 'loads') === 2) ok(gpu, `modules: the local started again, persist went on, 3 nodes follow the new functions with self kept (${line})`);
      else fail(gpu, `modules: ${!reset ? 'the local did not start again; ' : ''}${!went_on ? 'persist did not go on; ' : ''}${!follows ? 'the nodes do not follow the new code with self kept; ' : ''}${line}`);
    } finally { await r.close(); }
  }

  // ---- errors
  {
    const r = await Romdev.load({ cart: autoCart, gpu, label: 'devloop' });
    try {
      await r.stepTo(200);
      const shot = (n) => r.shot(join(OUT, `error-${n}-${gpu}.png`));
      const before = panel(await shot('0-before'));
      await r.call('wasm', { op: 'events' }); // the log so far
      const logged = async () => ((await r.call('wasm', { op: 'events' })).log || []).map((e) => e.text || '').filter((t) => /lua/.test(t));
      // a file that does not compile
      let f0 = await r.fields();
      let p = await push(r, { 'main.lua': MAIN + '\nthis is not lua(\n' });
      await r.step(30);
      let f1 = await r.fields();
      const syn = panel(await shot('1-syntax'));
      let log = await logged();
      const line = MAIN.split('\n').length + 1;
      const named = (t) => new RegExp(`main\\.lua:${line}:`).test(t);
      if (p.ok) fail(gpu, 'errors: a main.lua that does not compile was taken');
      else if (!named(p.error) || !log.some(named)) fail(gpu, `errors: the syntax error does not name main.lua:${line} in the reply (${p.error}) and the log (${JSON.stringify(log)})`);
      else if (!syn.seen || syn.contrast < 4.5 || f1['lua.error_shown'] !== 1) fail(gpu, `errors: no readable panel for the syntax error (dark share ${syn.share.toFixed(2)}, contrast ${syn.contrast.toFixed(1)}, lua.error_shown ${f1['lua.error_shown']})`);
      else if (!(f1['game.ticks'] - f0['game.ticks'] >= 29) || f1['lua.generation'] !== f0['lua.generation']) fail(gpu, `errors: the old code did not keep running (ticks ${f0['game.ticks']} to ${f1['game.ticks']}, generation ${f0['lua.generation']} to ${f1['lua.generation']})`);
      else ok(gpu, `errors: a file that does not compile: "${p.error.replace(/^.*?: /, '')}" in the reply and the log, on screen at ${syn.contrast.toFixed(1)}:1, the old code runs on (ticks ${f0['game.ticks']} to ${f1['game.ticks']})`);
      // the next good save clears it
      p = await push(r, { 'main.lua': MAIN });
      await r.step(5);
      const fixed = panel(await shot('2-fixed'));
      if (!p.ok || fixed.seen || (await r.fields())['lua.error_shown'] !== 0) fail(gpu, `errors: a good save did not clear the panel (${p.ok ? 'taken' : p.error}, dark share ${fixed.share.toFixed(2)})`);
      else ok(gpu, 'errors: the next good save clears the panel');
      // code that fails while running
      await logged();
      f0 = await r.fields();
      const bad = must(MAIN, 'function fixed_update(dt)\n', 'function fixed_update(dt)\n  local nothing = nil\n  nothing.here = 1 -- the deliberate error\n');
      const bad_line = bad.split('\n').findIndex((l) => l.includes('the deliberate error')) + 1;
      p = await push(r, { 'main.lua': bad });
      await r.step(30);
      f1 = await r.fields();
      const run = panel(await shot('3-runtime'));
      log = await logged();
      const named2 = (t) => new RegExp(`main\\.lua:${bad_line}:`).test(t);
      const text = String(f1['lua.error'] || '');
      if (!p.ok) fail(gpu, `errors: the file with a runtime error was refused at load: ${p.error}`);
      else if (!log.some(named2)) fail(gpu, `errors: the runtime error is not in the log with main.lua:${bad_line} (${JSON.stringify(log)})`);
      else if (!run.seen || run.contrast < 4.5 || f1['lua.error_shown'] !== 1) fail(gpu, `errors: no readable panel for the runtime error (dark share ${run.share.toFixed(2)}, contrast ${run.contrast.toFixed(1)})`);
      else if (!(f1['game.ticks'] - f0['game.ticks'] >= 28) || f1['lua.reverts'] !== f0['lua.reverts'] + 1) fail(gpu, `errors: after the runtime error the old code did not take over (ticks ${f0['game.ticks']} to ${f1['game.ticks']}, reverts ${f1['lua.reverts']})`);
      else ok(gpu, `errors: code that fails while running: main.lua:${bad_line} in the log, on screen at ${run.contrast.toFixed(1)}:1 (${JSON.stringify(text.slice(0, 60))}), the code from before the reload runs on (ticks ${f0['game.ticks']} to ${f1['game.ticks']})`);
      p = await push(r, { 'main.lua': MAIN });
      await r.step(5);
      const fixed2 = panel(await shot('4-fixed'));
      // the control: the pictures without an error have no panel
      if (before.seen || fixed.seen || fixed2.seen || !p.ok) fail(gpu, `errors control: a picture with no error reads as having the panel (dark shares ${before.share.toFixed(2)}, ${fixed.share.toFixed(2)}, ${fixed2.share.toFixed(2)})`);
      else ok(gpu, `errors control: no panel before the error or after the fixes (dark shares ${before.share.toFixed(2)}, ${fixed.share.toFixed(2)}, ${fixed2.share.toFixed(2)}; with the error ${syn.share.toFixed(2)} and ${run.share.toFixed(2)})`);
    } finally { await r.close(); }
  }
}
process.exit(failed ? 1 : 0);
