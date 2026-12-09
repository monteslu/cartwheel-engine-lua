// Pictures for the checks, in plain Node: a PNG (romdev's screenshots) or a PPM (the native player's --shot) read
// into RGBA, and what a check asks of one.
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

/** { w, h, rgba } of an 8-bit PNG (grey, RGB, palette, grey+alpha or RGBA; not interlaced) or a binary PPM (P6) */
export function readImage(file) {
  const b = readFileSync(file);
  if (b.toString('ascii', 0, 2) === 'P6') {
    const head = /^P6\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(b.toString('latin1', 0, 64));
    if (!head) throw new Error(`${file}: not a PPM this reads`);
    const w = +head[1], h = +head[2], px = b.subarray(head[0].length), rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) rgba[i * 4] = px[i * 3], rgba[i * 4 + 1] = px[i * 3 + 1], rgba[i * 4 + 2] = px[i * 3 + 2], rgba[i * 4 + 3] = 255;
    return { w, h, rgba };
  }
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file}: neither a PNG nor a PPM`);
  let p = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, palette = null;
  const idat = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p), kind = b.toString('ascii', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') w = d.readUInt32BE(0), h = d.readUInt32BE(4), depth = d[8], type = d[9], interlace = d[12];
    else if (kind === 'PLTE') palette = d;
    else if (kind === 'IDAT') idat.push(d);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error(`${file}: a PNG of depth ${depth}${interlace ? ', interlaced' : ''}, which this does not read`);
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const raw = inflateSync(Buffer.concat(idat)), stride = w * ch, out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[row + x - ch] : 0, up = y ? out[row - stride + x] : 0, c = x >= ch && y ? out[row - stride + x - ch] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const q = a + up - c, pa = Math.abs(q - a), pb = Math.abs(q - up), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      out[row + x] = v & 255;
    }
  }
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = i * ch;
    let r, g, bl, al = 255;
    if (type === 0) r = g = bl = out[s];
    else if (type === 4) r = g = bl = out[s], al = out[s + 1];
    else if (type === 3) r = palette[out[s] * 3], g = palette[out[s] * 3 + 1], bl = palette[out[s] * 3 + 2];
    else r = out[s], g = out[s + 1], bl = out[s + 2], al = type === 6 ? out[s + 3] : 255;
    rgba[i * 4] = r, rgba[i * 4 + 1] = g, rgba[i * 4 + 2] = bl, rgba[i * 4 + 3] = al;
  }
  return { w, h, rgba };
}

/** colours in a picture (each channel cut to 5 bits) and the share of its pixels lighter than near-black */
export function look(file) {
  const { w, h, rgba } = readImage(file);
  const seen = new Set();
  let lit = 0;
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    seen.add((r >> 3) << 10 | (g >> 3) << 5 | (b >> 3));
    if (r + g + b > 90) lit++;
  }
  return { w, h, rgba, colours: seen.size, lit: lit / (w * h) };
}

/** the share of pixels whose channels differ by more than fuzz between two pictures of one size */
export function differing(a, b, fuzz = 8) {
  if (a.w !== b.w || a.h !== b.h) return 1;
  let n = 0;
  for (let i = 0; i < a.w * a.h; i++) {
    const d = Math.max(Math.abs(a.rgba[i * 4] - b.rgba[i * 4]), Math.abs(a.rgba[i * 4 + 1] - b.rgba[i * 4 + 1]), Math.abs(a.rgba[i * 4 + 2] - b.rgba[i * 4 + 2]));
    if (d > fuzz) n++;
  }
  return n / (a.w * a.h);
}
