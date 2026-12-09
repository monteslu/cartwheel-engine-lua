// The contrast rule (games/common/boardkit/bk_contrast.h) measured on a rendered frame: each HUD text the kit's audit
// noted (bk_audit.h: box, colour, outline, size) against what the frame shows behind it.
//
//   const rows = measureFrame(img, audit)   // img: { w, h, rgba } (tools/lib/png.mjs readImage), audit: the bk.contrast JSON
//
// The ground of a text is the commonest colour in its box once the letters (pixels near the text's colour) and its
// outline are left out: the panel, band or table it sits on. Text with an outline of its own (at least
// OUTLINE_MIN of its size, mostly opaque) is read against the outline over that ground. A text whose colour shows
// nowhere in its box (covered by a later panel, or not drawn this frame) is "hidden" and not judged.
export const TEXT_CONTRAST = 4.5, TEXT_CONTRAST_LARGE = 3.0, TEXT_LARGE_PX = 42, OUTLINE_MIN = 0.08;
const FADED = 0.3; // text this transparent is all but gone: not judged (a dimmed line at 0.5 is judged)

const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export const over = ([r, g, b, a = 1], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];
export function ratio(fg, bg) {
  const a = luminance(over(fg, bg)), b = luminance(bg);
  return a > b ? (a + 0.05) / (b + 0.05) : (b + 0.05) / (a + 0.05);
}
export const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
const dist255 = (p, c) => Math.hypot(p[0] - c[0] * 255, p[1] - c[1] * 255, p[2] - c[2] * 255);

export function measureText(img, e) {
  const W = img.w, H = img.h, d = img.rgba;
  const x0 = Math.max(0, Math.floor(e.box[0] * W)), x1 = Math.min(W, Math.ceil(e.box[2] * W));
  const y0 = Math.max(0, Math.floor(e.box[1] * H)), y1 = Math.min(H, Math.ceil(e.box[3] * H));
  const row = { text: e.t, at: e.at, px: e.px, fill: hex(e.c), need: e.px >= TEXT_LARGE_PX ? TEXT_CONTRAST_LARGE : TEXT_CONTRAST };
  if (x1 - x0 < 3 || y1 - y0 < 3) return { ...row, skip: 'off screen' };
  if (e.c[3] < FADED) return { ...row, skip: 'fading' };
  if (e.covered) return { ...row, skip: 'covered' }; // a panel drawn over it in the same pass (a banner)
  // a fading text fades with its outline: both are judged at full strength
  const oA = e.c[3] < 0.9 && e.c[3] > 0 ? Math.min(1, e.o[3] / e.c[3]) : e.o[3];
  const outlined = oA >= 0.6 && e.ow >= OUTLINE_MIN;
  const area = (x1 - x0) * (y1 - y0);
  let bins, n;
  // a text close to its ground in colour (the very thing the rule catches) leaves too little after the letters go:
  // then the commonest colour of the whole box is the ground (letters cover far less of a box than its ground)
  for (const strict of [true, false]) {
    bins = new Map(), n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4, p = [d[i], d[i + 1], d[i + 2]];
      if (strict && dist255(p, e.c) < 60) continue;               // the letters (and their soft edges)
      if (strict && e.o[3] > 0 && dist255(p, e.o) < 40) continue; // the outline
      const k = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4);
      let b = bins.get(k);
      if (!b) bins.set(k, (b = [0, 0, 0, 0]));
      b[0] += p[0], b[1] += p[1], b[2] += p[2], b[3]++, n++;
    }
    if (n >= area * 0.3) break;
  }
  if (!n) return { ...row, skip: 'no ground (box all text)' };
  let best = null;
  for (const b of bins.values()) if (!best || b[3] > best[3]) best = b;
  const bg = [best[0] / best[3] / 255, best[1] / best[3] / 255, best[2] / best[3] / 255, 1];
  const ground = outlined ? over([e.o[0], e.o[1], e.o[2], oA], bg) : bg;
  // the letters must show: pixels of the text's colour over its ground
  const ink = over(e.c, ground);
  let lit = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    if (dist255([d[i], d[i + 1], d[i + 2]], ink) < 40) lit++;
  }
  if (lit < Math.max(4, area * 0.004)) return { ...row, skip: 'hidden', ground: hex(ground) };
  // a text fading in or out, or dimmed as inactive (WCAG 1.4.3 leaves inactive parts out), is judged at its full
  // strength: the colour it settles at must read
  const r = ratio(e.c[3] < 0.9 ? [e.c[0], e.c[1], e.c[2], 1] : e.c, ground);
  return { ...row, ground: hex(ground), outlined, groundShare: best[3] / n, ratio: r, ok: r >= row.need };
}

export function measureFrame(img, audit) {
  return (audit.texts || []).map((e) => measureText(img, e));
}

// ---- the scene: the table at the table camera, with the HUD hidden (BK_NO_HUD) ----
// meanL:    the frame's mean CIE L* (0 black .. 100 white) at least 30: darker, a table and its pieces go murky.
// range:    the 2nd to 98th percentile span of L* at least 45: a scene all in one tone (grey on grey, brown on brown)
//           has no darks and lights to tell pieces from ground; 45 L* is about what two colours 3:1 apart span at
//           mid tones, with room for the shading in between.
// standout: where something meets its surround (a 24 px tile at 1080 lines, native scale, whose 90th and 10th
//           percentile luminance differ by 1.25:1 or more), the share that reaches 3:1 (WCAG 1.4.11, the contrast of
//           graphical objects) at least 15%: pieces that blend into the board leave edges but few strong ones. Measured
//           among the edges, not the whole frame, so a sparse board on a plain table is not penalised for its cloth.
export const SCENE = { meanL: 30, range: 45, standout: 0.15 };
const lstar = (y) => (y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y);
const LIN = Array.from({ length: 256 }, (_, i) => lin(i / 255));
export function measureScene(img) {
  const { w: W, h: H, rgba: d } = img;
  const Y = new Float32Array(W * H), L = new Float32Array(W * H);
  let sum = 0;
  for (let i = 0; i < W * H; i++) {
    Y[i] = 0.2126 * LIN[d[i * 4]] + 0.7152 * LIN[d[i * 4 + 1]] + 0.0722 * LIN[d[i * 4 + 2]];
    L[i] = lstar(Y[i]);
    sum += L[i];
  }
  const meanL = sum / (W * H), Ls = Float32Array.from(L).sort();
  const range = Ls[Math.floor(0.98 * (Ls.length - 1))] - Ls[Math.floor(0.02 * (Ls.length - 1))];
  const T = Math.max(8, Math.round(H / 45));
  let edges = 0, strong = 0;
  const v = new Float32Array(T * T);
  for (let ty = 0; ty + T <= H; ty += T) for (let tx = 0; tx + T <= W; tx += T) {
    let k = 0;
    for (let y = ty; y < ty + T; y++) for (let x = tx; x < tx + T; x++) v[k++] = Y[y * W + x];
    const s = v.slice(0, k).sort();
    const r = (s[Math.floor(k * 0.9)] + 0.05) / (s[Math.floor(k * 0.1)] + 0.05);
    if (r >= 1.25) { edges++; if (r >= 3) strong++; }
  }
  const standout = edges ? strong / edges : 0;
  const fails = [];
  if (meanL < SCENE.meanL) fails.push(`mean L* ${meanL.toFixed(1)} < ${SCENE.meanL}`);
  if (range < SCENE.range) fails.push(`L* range ${range.toFixed(1)} < ${SCENE.range}`);
  if (standout < SCENE.standout) fails.push(`standout ${(standout * 100).toFixed(1)}% < ${SCENE.standout * 100}%`);
  return { meanL, range, spread: range, standout, ok: !fails.length, fails };
}
// the controls a scene check must fail: the same frame darkened (a dim table) and flattened toward its mean colour
// (pieces blending into the board)
export function sceneControls(img) {
  const { w, h, rgba } = img, n = w * h;
  const dark = new Uint8Array(rgba), flat = new Uint8Array(rgba);
  let m = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) m[c] += rgba[i * 4 + c];
  m = m.map((v) => v / n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) {
    dark[i * 4 + c] = Math.round(rgba[i * 4 + c] * 0.45);
    flat[i * 4 + c] = Math.round(m[c] + (rgba[i * 4 + c] - m[c]) * 0.3);
  }
  return { dark: measureScene({ w, h, rgba: dark }), flat: measureScene({ w, h, rgba: flat }) };
}
