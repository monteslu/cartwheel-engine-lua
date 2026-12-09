// The contrast check: Tramontane's HUD text, measured on its own rendered frames through romdev, holds the kit's rule
// (boardkit's bk_contrast): 4.5:1 against what it sits on, 3:1 for large text (42 px and up at 1080 lines).
//
//   node tests/contrast.mjs [--gpu gl|webgpu] [--out out/contrast-<build>]      (TM_BUILD=lua|c picks the build)
//   node tests/contrast.mjs --selftest      (the self-test alone: no GPU)
//
// Two runs, so every kind of text shows: the self-playing cart with two computer seats (the panels, the turn line,
// the last move, the result banner), and a person against a computer (the how-to-play card, the prompt bar, a
// tooltip with its close-up). At each frame the check takes the picture (romdev screenshot) and, without stepping,
// the kit's audit of that same frame (the debug field bk.contrast): where each text was drawn, in which colour and
// outline, at which size, and by which file and line. tests/lib/contrast.mjs finds each text's ground in the frame
// and its contrast ratio. The check fails on any text under the rule, on a run where no text could be judged, and
// on a card face text under the rule (the debug field bk.faces: the wind cards' names).
//
// CONTROLS that must fail: the self-test (a drawn frame with a seat's old ink on a dark band must fail, the readable
// ink must pass; a table darkened or flattened must fail the scene check), and on the real frames the same pictures
// and audits washed out to a quarter of their contrast, which must fall under the rule.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openCart, ROOT, BUILD, sdkTools, luaErrorCount } from './lib/romdev.mjs';
import { hex, measureFrame, measureText, measureScene, sceneControls, TEXT_CONTRAST } from './lib/contrast.mjs';
const { readImage } = await import(join(sdkTools(), 'lib/png.mjs'));

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const GPU = opt('--gpu', 'gl');
const OUT = resolve(ROOT, opt('--out', `out/contrast-${BUILD}`));

// ---- self-test: the measurement on a frame drawn here ----
function selftest() {
  const W = 240, H = 48, rgba = new Uint8Array(W * H * 4);
  const paint = (ink) => {
    for (let i = 0; i < W * H; i++) rgba.set([30, 23, 17, 255], i * 4);           // the dark band
    for (let x = 12; x < 228; x += 9) for (let y = 12; y < 36; y++)                 // strokes of letters
      for (let k = 0; k < 3; k++) rgba.set([...ink.map((v) => Math.round(v * 255)), 255], (y * W + x + k) * 4);
    return { w: W, h: H, rgba };
  };
  const rec = (c) => ({ box: [0, 0, 1, 1], px: 32, c: [...c, 1], o: [0, 0, 0, 0], ow: 0, t: 'Indigo builds a house', at: 'selftest' });
  const old = [0x3a / 255, 0x6a / 255, 0xd8 / 255], lifted = [0x4c / 255, 0x88 / 255, 0xe2 / 255];
  const a = measureText(paint(old), rec(old)), b = measureText(paint(lifted), rec(lifted));
  const okA = a.ok === false, okB = b.ok === true;
  console.log(`${okA ? 'CONTROL' : 'FAIL'} self-test: the old blue ink on the dark band measures ${a.ratio?.toFixed(2)}:1 (under ${TEXT_CONTRAST})${okA ? ': caught' : ': NOT caught'}`);
  console.log(`${okB ? 'ok  ' : 'FAIL'} self-test: the readable blue ink measures ${b.ratio?.toFixed(2)}:1`);
  const SW = 480, SH = 270, t = new Uint8Array(SW * SH * 4);
  for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
    const grain = 12 * Math.sin(y * 0.7 + Math.sin(x * 0.05) * 3);
    let c = [150 + grain, 110 + grain, 70 + grain];
    const px = x % 60, py = y % 54;
    if ((px - 30) ** 2 + (py - 27) ** 2 < 14 ** 2) c = ((x / 60 + y / 54) | 0) % 2 ? [235, 228, 210] : [40, 34, 30];
    t.set([...c.map((v) => Math.max(0, Math.min(255, Math.round(v)))), 255], (y * SW + x) * 4);
  }
  const table = { w: SW, h: SH, rgba: t }, good = measureScene(table), ctl = sceneControls(table);
  const okS = good.ok, okD = !ctl.dark.ok, okF = !ctl.flat.ok;
  console.log(`${okS ? 'ok  ' : 'FAIL'} self-test: a drawn table passes the scene check (L* ${good.meanL.toFixed(1)}, range ${good.range.toFixed(1)}, standout ${(good.standout * 100).toFixed(1)}%)`);
  console.log(`${okD ? 'CONTROL' : 'FAIL'} self-test: the table darkened fails (${ctl.dark.fails.join(', ') || 'passed'})${okD ? ': caught' : ''}`);
  console.log(`${okF ? 'CONTROL' : 'FAIL'} self-test: the table flattened (pieces blending in) fails (${ctl.flat.fails.join(', ') || 'passed'})${okF ? ': caught' : ''}`);
  return okA && okB && okS && okD && okF;
}
if (!selftest()) process.exit(1);
if (argv.includes('--selftest')) process.exit(0);
mkdirSync(OUT, { recursive: true });

function decodeField(v) {
  if (v == null) return null;
  let s = v;
  if (Array.isArray(v)) s = Buffer.from(v).toString('utf8');
  else if (typeof v === 'object' && typeof v.hex === 'string') s = Buffer.from(v.hex, 'hex').toString('utf8');
  else if (typeof v === 'object') s = v.text ?? v.string ?? JSON.stringify(v);
  if (typeof s === 'string' && /^[0-9a-f]+$/i.test(s) && s.length % 2 === 0 && !s.startsWith('{')) s = Buffer.from(s, 'hex').toString('utf8');
  s = String(s);
  const z = s.indexOf('\0');
  return JSON.parse(z >= 0 ? s.slice(0, z) : s);
}
// the control: the frame and its audit washed out toward mid grey (k of the contrast left)
const washImage = (img, k) => { const d = new Uint8Array(img.rgba); for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) d[i + c] = Math.round(127.5 + (d[i + c] - 127.5) * k); return { ...img, rgba: d }; };
const washColour = (c, k) => [0.5 + (c[0] - 0.5) * k, 0.5 + (c[1] - 0.5) * k, 0.5 + (c[2] - 0.5) * k, c[3]];
const washAudit = (a, k) => ({ ...a, texts: a.texts.map((t) => ({ ...t, c: washColour(t.c, k), o: washColour(t.o, k) })) });

// the runs: [name, app, env, a timeline of presses, the frames looked at]
const RUNS = [
  ['self-playing', 'tramontane_auto', 'TRAMONTANE_SEATS=c1,c1', [], [200, 600, 1800]],
  ['a person', 'tramontane', 'TRAMONTANE_SEATS=p:c1 TRAMONTANE_SEED=2026',
    [{ frame: 80, buttons: ['south'], until: 83 }, { frame: 160, buttons: ['south'], until: 163 }, { frame: 240, buttons: ['south'], until: 243 }],
    [60, 140, 220, 300]],
];
let failed = 0, judged = 0, hidden = 0, minRatio = Infinity, minAt = '', washedFails = 0, washedJudged = 0;
const found = new Map(), scenes = [], sceneBroken = [];
let faces = null;
for (const [name, app, env, timeline, frames] of RUNS) {
  const h = await openCart(app, { gpu: GPU, tag: 'contrast' });
  try {
    await h.command(`env BK_CONTRAST_AUDIT=1 ${env}`);
    for (const f of frames) {
      await h.schedule(timeline, f);
      const tag = `${GPU}-${name.replace(/\W+/g, '-')}-f${f}`, png = join(OUT, `${tag}.png`);
      await h.shot(png);
      const audit = decodeField(await h.read('bk.contrast'));
      if (!audit || !Array.isArray(audit.texts)) throw new Error(`no bk.contrast audit at frame ${f}`);
      const img = readImage(png);
      for (const r of measureFrame(img, audit)) {
        if (r.skip) { if (r.skip === 'hidden') hidden++; continue; }
        judged++;
        if (r.ratio < minRatio) minRatio = r.ratio, minAt = `${r.text} (${r.at}, ${name}, frame ${f})`;
        const key = `${r.at}|${r.fill}|${r.ground}`;
        if (!r.ok && (!found.has(key) || found.get(key).ratio > r.ratio)) found.set(key, { ...r, frame: f, run: name });
      }
      for (const r of measureFrame(washImage(img, 0.25), washAudit(audit, 0.25))) { if (r.skip) continue; washedJudged++; if (!r.ok) washedFails++; }
      // the scene: the same moment with the HUD hidden (two frames on)
      await h.command('env BK_NO_HUD=1');
      await h.step(1);
      const spng = join(OUT, `${tag}-scene.png`);
      await h.shot(spng);
      await h.command('env BK_NO_HUD=0');
      const simg = readImage(spng), sc = measureScene(simg), ctl = sceneControls(simg);
      scenes.push({ run: name, frame: f, meanL: +sc.meanL.toFixed(1), range: +sc.range.toFixed(1), standout: +(sc.standout * 100).toFixed(1), fails: sc.fails });
      if (ctl.dark.ok || ctl.flat.ok) sceneBroken.push(`${name} frame ${f}: the ${ctl.dark.ok ? 'darkened' : 'flattened'} control passed`);
    }
    faces = decodeField(await h.read('bk.faces'));
  } catch (e) {
    console.log(`FAIL contrast ${BUILD} ${GPU} (${name}): ${e.message}`);
    failed++;
  } finally { await h.close(); }
}
const fails = [...found.values()].sort((a, b) => a.ratio - b.ratio);
writeFileSync(join(OUT, `${GPU}.json`), JSON.stringify({ build: BUILD, gpu: GPU, judged, hidden, minRatio: +minRatio.toFixed(2), minAt, fails, scenes, faces, washedJudged, washedFails }, null, 1));
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };
say(judged > 20, `contrast ${BUILD} ${GPU}: ${judged} texts judged over ${RUNS.reduce((a, r) => a + r[4].length, 0)} frames (${hidden} hidden)`);
say(!fails.length, fails.length ? `contrast ${BUILD} ${GPU}: ${fails.length} text colour(s) under the rule; lowest ${minRatio.toFixed(2)}:1\n` +
  fails.slice(0, 20).map((r) => `     ${r.ratio.toFixed(2)}:1 < ${r.need} "${r.text}" ${r.fill} on ${r.ground}${r.outlined ? ' (outline)' : ''} ${r.px.toFixed(0)} px at ${r.at}, ${r.run}, frame ${r.frame}`).join('\n')
  : `contrast ${BUILD} ${GPU}: every text reaches the rule, lowest ${minRatio.toFixed(2)}:1 ("${minAt}")`);
const faceFails = faces?.fails || [];
say(faces && faces.judged > 0 && !faceFails.length, faces ? (faceFails.length ? `contrast ${BUILD} ${GPU} faces: ${faceFails.length} face text(s) under the rule\n` +
  faceFails.slice(0, 12).map((e) => `     ${e.ratio.toFixed(2)}:1 < ${e.need} "${e.t}" ${hex(e.fg)} on ${hex(e.bg)} at ${e.at}`).join('\n')
  : `contrast ${BUILD} ${GPU} faces: ${faces.judged} card face texts judged, all reach the rule (${faces.unknown} on art, not judged)`) : `contrast ${BUILD} ${GPU}: no bk.faces field`);
const sceneFails = scenes.filter((x) => x.fails.length);
say(!sceneFails.length && !sceneBroken.length, `contrast ${BUILD} ${GPU} scene: ${sceneFails.length ? sceneFails.map((x) => `${x.run} frame ${x.frame}: ${x.fails.join(', ')}`).join('; ')
  : sceneBroken.length ? `the scene check cannot fail here: ${sceneBroken.join('; ')}` : scenes.map((x) => `f${x.frame} L*${x.meanL} range ${x.range} standout ${x.standout}%`).join('; ')}`);
say(washedFails > 0, washedFails > 0 ? `CONTROL ${BUILD} ${GPU}: the same frames washed out to a quarter of their contrast put ${washedFails} of ${washedJudged} texts under the rule: caught`
  : `CONTROL ${BUILD} ${GPU} not caught: the washed-out frames passed (${washedJudged} judged)`);
process.exit(failed || luaErrorCount() ? 1 : 0);
