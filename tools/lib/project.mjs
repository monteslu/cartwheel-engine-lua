// What a game's project.cwproj says about its cart, as the engine's own build reads it (its cmake/app.cmake and
// tools/lib/cart-controls.mjs, and wasmcart's pack tool): the manifest's name, version, title, description, author,
// controls, net.domains and art. tools/pack.mjs writes the manifest from this; tests/pack.mjs holds it to what the
// engine's build writes for the same game.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** key = value lines in file order; '#' comments and blank lines skipped; surrounding quotes and spaces stripped */
export function parseProject(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    let v = line.slice(eq + 1).trim();
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    out.push([line.slice(0, eq).trim(), v]);
  }
  return out;
}

/** what is wrong with a version as semver 2.0.0, or null */
export function semverProblem(v) {
  const id = '[0-9A-Za-z-]+';
  const m = new RegExp(`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${id}(?:\\.${id})*))?(?:\\+${id}(?:\\.${id})*)?$`).exec(String(v));
  if (!m) return 'not MAJOR.MINOR.PATCH[-prerelease][+build], or a number with a leading zero';
  const bad = (m[4] || '').split('.').find((x) => /^0\d+$/.test(x));
  return bad ? `prerelease identifier ${bad} is a number with a leading zero` : null;
}
/** project.cwproj's 1 and 1.2 as 1.0.0 and 1.2.0 */
export const normalizeVersion = (v) => (/^\d+(\.\d+)?$/.test(v) ? (v + '.0.0').split('.').slice(0, 3).join('.') : v);

// the wasmcart SPEC's control tokens, in its order, and the engine's names for them
const SPEC_CONTROLS = ['dpad', 'a', 'b', 'x', 'y', 'l', 'r', 'start', 'select', 'left_stick', 'right_stick', 'left_trigger', 'right_trigger', 'l3', 'r3'];
const PAD_TOKEN = {
  south: 'a', east: 'b', west: 'x', north: 'y', back: 'select', start: 'start', lstick: 'l3', rstick: 'r3', lshoulder: 'l', rshoulder: 'r',
  up: 'dpad', down: 'dpad', left: 'dpad', right: 'dpad',
};
const AXIS_TOKEN = { lx: 'left_stick', ly: 'left_stick', rx: 'right_stick', ry: 'right_stick', lt: 'left_trigger', rt: 'right_trigger' };
const SHELL_CONTROLS = ['dpad', 'a', 'b', 'start']; // what the engine's menus and pause read

/**
 * The manifest's `controls` (the parts of the pad a host drawing on-screen controls shows): every pad and axis
 * binding of the project's input map, plus the shell's; `controls = a, b` in the project replaces that and
 * `controls = none` gives an empty list; a project with no input map gets no field (null).
 * @param {[string, string][]} entries parseProject's
 * @returns {string[] | null}
 */
export function projectControls(entries) {
  const over = entries.filter(([k]) => k === 'controls').pop();
  if (over) {
    const list = over[1].split(/[\s,]+/).filter(Boolean);
    return list.length === 1 && list[0] === 'none' ? [] : list;
  }
  const map = entries.filter(([k]) => k.startsWith('input.') && k.length > 6).map(([, v]) => v.split(',').map((s) => s.trim()).filter(Boolean));
  if (!map.length) return null;
  const set = new Set(SHELL_CONTROLS);
  for (const binds of map) for (const b of binds) {
    let m = /^pad:([a-z]+)$/.exec(b), t = null;
    if (m) t = PAD_TOKEN[m[1]] ?? null;
    else if ((m = /^axis:([a-z]+)[+-](@[0-9.]+)?$/.exec(b))) t = AXIS_TOKEN[m[1]] ?? null;
    if (t) set.add(t);
  }
  return SPEC_CONTROLS.filter((t) => set.has(t));
}

/** a PNG's or JPEG's size from its first bytes; null for anything else */
function imageInfo(b) {
  if (!b || b.length < 24) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let o = 2; o + 9 < b.length;) {
      if (b[o] !== 0xff) return null;
      const m = b[o + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: 'jpeg', width: b.readUInt16BE(o + 7), height: b.readUInt16BE(o + 5) };
      o += 2 + b.readUInt16BE(o + 2);
    }
  }
  return null;
}
const ART_KEYS = ['icon', 'cover', 'background', 'logo', 'title'];
const IMAGE = /\.(png|jpe?g)$/i;
const safePath = (p) => typeof p === 'string' && p.length > 0 && !p.startsWith('/') && !p.split(/[\\/]/).includes('..');

/**
 * A game's art directory for launchers: art.json naming the files (the manifest's own shape, paths relative to the
 * directory), or else files named for their key (icon.png, cover.jpg, background, logo, title) and screenshot*.png
 * in name order. Throws on a file that is missing or is not a PNG or JPEG.
 * @returns {{ manifest: object, files: { fullPath: string, zipPath: string }[] }}
 */
export function readArtDir(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`${dir} is not a directory`);
  const names = readdirSync(dir).filter((n) => !n.startsWith('.'));
  let spec = {};
  if (names.includes('art.json')) {
    try { spec = JSON.parse(readFileSync(join(dir, 'art.json'), 'utf8')); } catch (e) { throw new Error(`art.json is not valid JSON: ${e.message}`); }
  } else {
    for (const k of ART_KEYS) {
      const f = names.find((n) => IMAGE.test(n) && n.replace(IMAGE, '').toLowerCase() === k);
      if (f) spec[k] = f;
    }
    const shots = names.filter((n) => IMAGE.test(n) && /^screenshot/i.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (shots.length) spec.screenshots = shots.map((path) => ({ path }));
  }
  const manifest = {}, files = [];
  const add = (key, rel) => {
    if (!safePath(rel)) throw new Error(`${key} path "${rel}" must be relative to the art directory`);
    const fullPath = join(dir, rel);
    let b;
    try { b = readFileSync(fullPath); } catch { throw new Error(`${key} ${rel} not found`); }
    if (!imageInfo(b)) throw new Error(`${key} ${rel} is not a PNG or JPEG`);
    const zipPath = 'art/' + rel.replace(/\\/g, '/');
    if (!files.some((f) => f.zipPath === zipPath)) files.push({ fullPath, zipPath });
    return zipPath;
  };
  for (const k of ART_KEYS) if (spec[k] !== undefined) manifest[k] = add(k, spec[k]);
  if (spec.screenshots !== undefined) {
    if (!Array.isArray(spec.screenshots)) throw new Error('screenshots must be an array');
    manifest.screenshots = spec.screenshots.map((s) => {
      const entry = typeof s === 'string' ? { path: s } : s;
      const out = { path: add('screenshot', entry.path) };
      if (entry.label) out.label = String(entry.label);
      return out;
    });
  }
  return { manifest, files };
}

/**
 * A game directory's project: its settings and what they mean for the cart.
 * @param {string} dir the game's directory (project.cwproj in it)
 * @returns {{ entries: [string, string][], get(key: string): string | undefined, app: string, version: string | undefined,
 *   title?: string, description?: string, author?: string, art?: string, controls: string[] | null, net: string[] }}
 */
export function readProject(dir) {
  const file = join(dir, 'project.cwproj');
  if (!existsSync(file)) throw new Error(`${dir} has no project.cwproj: a game's directory holds its project file, its roots.txt and main.lua`);
  let text = readFileSync(file, 'utf8');
  // a bindings file the game loads itself counts as its input map (the engine's build reads it the same way)
  const cfg = join(dir, 'input.cfg');
  const entries = parseProject(text);
  const forControls = existsSync(cfg)
    ? [...parseProject(readFileSync(cfg, 'utf8')).map(([k, v]) => [`input.${k}`, v.replace(/(^|\s)#.*$/, '')]), ...entries] : entries;
  const get = (k) => entries.filter(([key]) => key === k).pop()?.[1];
  const net = (get('net.domains') || '').split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean);
  return {
    entries, get, app: get('app'), version: get('version'), title: get('title'), description: get('description'), author: get('author'),
    art: get('art'), controls: projectControls(forControls), net,
  };
}
