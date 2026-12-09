// Pirates' text against what is behind it, measured from the pictures: 4.5 to 1 or better (WCAG 2.x contrast, the
// relative luminance of the ink over that of the background, each plus 0.05).
//
// Each screen is run twice to the same frame, with the HUD and without it (the game's own PIRATES_NO_HUD switch), on
// the fixed clock, so the two pictures differ only where the HUD draws. Among those pixels, the ones in one of the
// HUD's text inks (the colours the game's text is drawn in, INKS below: glyph cores, where the ink is solid) are
// each compared with the brightest HUD pixel within 8 pixels of them that is background: not ink, and not within 2
// pixels of any ink (a glyph's antialiased edge is a blend of the two, not something the text is read against).
// That is the worst of the background the glyph has, sea foam showing through a see-through panel included. (A HUD
// pixel brighter than half the ink is taken for another mark, a pad icon beside the words, not for background.) The lowest ratio of each ink on each screen is
// printed, and every one must be at least 4.5.
// Control, which must fail: the same pictures with every panel pixel lightened halfway to white.
// --scene-cart <cart>: the cart the picture without the HUD is taken from (default: --cart). The C game reads its
// switch in its first frame, before a cart host can set it, so its HUD is measured against the Lua port's scene: the
// same sea and islands at the same frame (the two builds' pictures are compared by the identity check).
//   node tests/contrast.mjs [--gl] [--webgpu] [--cart <pirates.wasc>] [--scene-cart <pirates.wasc>] [--min 4.5]
import { romdev } from './lib/romdev.mjs';
import { mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.CW_PROJECT_ROOT ? resolve(process.env.CW_PROJECT_ROOT) : resolve(HERE, '..'), OUT = join(ROOT, 'out/contrast');
const { readImage } = await import(pathToFileURL(resolve(HERE, '../../../deps/cartwheel-sdk/linux-x64/tools/lib/png.mjs')));
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const CART = resolve(arg('--cart', join(ROOT, 'build/cart-wgpu/carts/pirates.wasc')));
const SCENE_CART = resolve(arg('--scene-cart', CART));
const MIN = +arg('--min', '4.5');
const BACKENDS = process.argv.includes('--gl') ? ['gl'] : process.argv.includes('--webgpu') ? ['webgpu'] : ['gl', 'webgpu'];
const rd = romdev({ session: `pirates-contrast-${process.pid}`, agent: process.env.ROMDEV_AGENT || 'pirates-contrast' });
mkdirSync(OUT, { recursive: true });
let fail = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); if (!ok) fail++; };

// the inks the game's text is drawn in (hud.lua / main.c: line, pline, cw_prompt_text and the labels)
const INKS = { white: 0xffffff, gold: 0xffdb92, amber: 0xffdf9d, mint: 0xa9f2c1, grey: 0x9aa6af, sage: 0x87c5a0, wind: 0xc2d6e0, hint: 0xd7d6ca, sand: 0xece1c4,
  silver: 0xc2c9cd, aqua: 0xa9f2e8, alarm: 0xffd59b, harbor: 0xffe6ba, p1: 0xe85642, p2: 0x4e97e6, p3: 0xe4bd47, p4: 0x79d28a, patrol: 0xf2907a };
// the screens: the debug requests sent at frame 30, the pad after them, the frames then run
const SCREENS = [
  { name: 'title', cmds: [], frames: 30 },
  { name: 'voyage', cmds: ['pirates_match 0 1'], frames: 30 },
  { name: 'race-4', cmds: ['pirates_match 1 4'], frames: 30 },
  { name: 'teams', cmds: ['pirates_match 2 2'], frames: 30 },
  { name: 'protected', cmds: ['pirates_match 1 1', 'pirates_sink 0'], frames: 140 },
  { name: 'harbor', cmds: ['pirates_match 0 1', 'pirates_stock 2 2 2'], frames: 30 },
  { name: 'pause', cmds: ['pirates_match 0 1'], frames: 30, press: 'start' },
  { name: 'result-voyage', cmds: ['pirates_test_voyage 1'], frames: 20 },
  { name: 'fight', cmds: ['pirates_match 1 1'], frames: 1500 },
];

async function picture(gpu, sc, hud) {
  // the switch rides on the load (romdev's firstCommand, answered in frame 1): the game reads it from frame 2 on
  const l = await rd.load(hud ? CART : SCENE_CART, gpu, { deterministicSeed: 1, deterministicStepMs: 1000 / 60, ...(hud ? {} : { firstCommand: 'env PIRATES_NO_HUD=1' }) });
  if (!hud && (l.firstCommandReply === undefined || l.firstCommandReply?.error)) { console.error(`the cart did not take env PIRATES_NO_HUD=1: ${JSON.stringify(l.firstCommandReply)}`); await rd.bye(3); }
  await rd.step(29);
  for (const c of sc.cmds) await rd.cmd(c);
  if (sc.press) await rd.press(sc.press, 2, 2);
  for (let f = 0; f < sc.frames - 1; f += 600) await rd.step(Math.min(600, sc.frames - 1 - f));
  const png = join(OUT, `${gpu}-${sc.name}-${hud ? 'hud' : 'scene'}.png`);
  await rd.shot(png);
  return readImage(png);
}

const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const LUM = new Float64Array(256).map((_, i) => lin(i));
const lum = (d, i) => 0.2126 * LUM[d[i]] + 0.7152 * LUM[d[i + 1]] + 0.0722 * LUM[d[i + 2]];
/** the lowest contrast of each ink in picture a (with the HUD) against picture b (without); lighten: the control */
function measure(a, b, lighten) {
  const w = a.w, h = a.h, A = a.rgba, B = b.rgba;
  const hud = new Uint8Array(w * h), L = new Float32Array(w * h), ink = new Int8Array(w * h).fill(-1);
  const inks = Object.entries(INKS).map(([name, v]) => ({ name, r: v >> 16, g: (v >> 8) & 255, b: v & 255, n: 0, min: Infinity, at: null }));
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    if (Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]) > 6) hud[p] = 1;
    for (let k = 0; k < inks.length; k++) {
      const c = inks[k];
      if (Math.abs(A[i] - c.r) <= 5 && Math.abs(A[i + 1] - c.g) <= 5 && Math.abs(A[i + 2] - c.b) <= 5) { ink[p] = k; break; }
    }
    L[p] = lum(A, i);
    if (lighten && hud[p] && ink[p] < 0) L[p] = (L[p] + 1) / 2;
  }
  const R = 8;
  for (let y = R + 2; y < h - R - 2; y++) for (let x = R + 2; x < w - R - 2; x++) {
    const p = y * w + x, k = ink[p];
    if (k < 0 || !hud[p]) continue;
    // a glyph core: its four neighbours are the same ink (not a thin antialiased edge, not a stray scene pixel)
    if (ink[p - 1] !== k || ink[p + 1] !== k || ink[p - w] !== k || ink[p + w] !== k) continue;
    // the darkest HUD pixel around is the panel; anything more than a quarter of the way from it to the ink is a
    // stroke or its antialiased edge (this glyph's, a neighbour's, a pad icon's outline), and so is anything within
    // 2 pixels of one. What is left is background, and its brightest pixel is the worst this glyph is read against.
    let lo = Infinity;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const q = p + dy * w + dx; if (hud[q] && L[q] < lo) lo = L[q]; }
    const T = lo + 0.25 * (L[p] - lo);
    let bg = -1;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const q = p + dy * w + dx;
      if (!hud[q] || L[q] > T || L[q] <= bg) continue;
      let clear = true;
      for (let ey = -2; ey <= 2 && clear; ey++) for (let ex = -2; ex <= 2; ex++) if (L[q + ey * w + ex] > T) { clear = false; break; }
      if (clear) bg = L[q];
    }
    if (bg < 0) continue;
    const ratio = (L[p] + 0.05) / (bg + 0.05), c = inks[k];
    c.n++;
    if (ratio < c.min) { c.min = ratio; c.at = [x, y]; }
  }
  return inks.filter((c) => c.n >= 12);
}

for (const gpu of BACKENDS) {
  console.log(`--- ${gpu}`);
  let seen = new Set(), lowest = Infinity, controlLowest = Infinity;
  for (const sc of SCREENS) {
    const a = await picture(gpu, sc, true), b = await picture(gpu, sc, false);
    const inks = measure(a, b, false);
    const low = inks.reduce((m, c) => Math.min(m, c.min), Infinity);
    for (const c of inks) seen.add(c.name);
    lowest = Math.min(lowest, low);
    controlLowest = Math.min(controlLowest, measure(a, b, true).reduce((m, c) => Math.min(m, c.min), Infinity));
    check(`${gpu} ${sc.name}: every text ink at least ${MIN} to 1 against what is behind it`, inks.length > 0 && low >= MIN,
      inks.map((c) => `${c.name} ${c.min.toFixed(2)}${c.min < MIN ? ` at ${c.at.join(',')}` : ''} (${c.n} px)`).join(', ') || 'no text ink found');
  }
  check(`${gpu} the check saw the game's inks`, seen.size >= 10, `${seen.size} of ${Object.keys(INKS).length}: ${[...seen].join(' ')}; lowest contrast anywhere ${lowest.toFixed(2)}`);
  check(`${gpu} control: the same screens with their panels lightened halfway to white fail`, controlLowest < MIN, `lowest ${controlLowest.toFixed(2)}`);
}
console.log(fail ? `${fail} FAILED` : 'all ok');
await rd.bye(fail ? 1 : 0);
