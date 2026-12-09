// The API as data: every public function (the engine's docs/api.json, three.h's t3_* prototypes),
// every type the headers declare, and what each C type is on the Lua side.
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSignature, parseTypes, parseFunctions, parseNumberMacros } from './cdecl.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SDK = join(ROOT, 'deps', 'cartwheel-sdk', 'cart-wgpu');
export const PATHS = {
  api: join(ROOT, 'deps', 'cartwheel-api', 'api.json'),
  include: join(SDK, 'include', 'cartwheel'),
  three: join(SDK, 'deps', 'three.c', 'include', 'three.h'),
  sdkManifest: join(SDK, 'manifest.json'),
  symbols: join(ROOT, 'api', 'symbols.txt'),
  exclusions: join(ROOT, 'api', 'exclusions.txt'),
  used: join(ROOT, 'api', 'used-by-games.txt'),
  hand: join(ROOT, 'player', 'bind.c'),
  gen: join(ROOT, 'player', 'gen'),
  docs: join(ROOT, 'docs', 'api'),
};

const INT_TYPES = new Set(['int', 'unsigned', 'unsigned int', 'long', 'long long', 'unsigned long', 'unsigned long long', 'short', 'unsigned short',
  'char', 'unsigned char', 'signed char', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'size_t',
  'intptr_t', 'uintptr_t', 'GLenum', 'GLuint', 'GLint']);
const NUM_TYPES = new Set(['float', 'double']);

export function loadModel(ov = {}) {
  for (const p of [PATHS.api, PATHS.include, PATHS.three]) if (!existsSync(p)) throw new Error(`${p} is missing: run ./build.sh once (it fetches the engine SDK and its api.json)`);
  const api = JSON.parse(readFileSync(PATHS.api, 'utf8'));
  const version = JSON.parse(readFileSync(PATHS.sdkManifest, 'utf8')).version;
  const types = new Map();
  const macros = [];
  const families = [];
  const addTypes = (src, family) => {
    for (const t of parseTypes(src)) {
      if (!t.name) { if (t.kind === 'enum') types.set(`(enum ${family} ${types.size})`, { ...t, family, anonymous: true }); continue; }
      const old = types.get(t.name);
      if (old && old.kind !== 'opaque' && t.kind === 'opaque') continue; // a forward declaration after the real one
      types.set(t.name, { ...t, family });
    }
    for (const m of parseNumberMacros(src)) macros.push({ ...m, family });
  };
  const functions = new Map();
  for (const h of api.headers) {
    const family = h.header.replace(/^cartwheel\//, '').replace(/\.h$/, '');
    let src = readFileSync(join(PATHS.include, family + '.h'), 'utf8');
    // a type two headers define differently is renamed in one of them (overrides.mjs)
    const rename = Object.entries(ov.renameTypes?.[family] || {});
    const rn = (text) => rename.reduce((t, [a, b]) => t.replace(new RegExp(`\\b${a}\\b`, 'g'), b), text);
    src = rn(src);
    addTypes(src, family);
    families.push({ name: family, header: h.header, summary: h.summary });
    for (const f of h.functions) {
      if (f.name.startsWith('cw__')) continue; // the engine's own internals: not public
      if (functions.has(f.name)) continue;
      functions.set(f.name, { ...f, family, header: h.header, sig: parseSignature(rn(f.signature)) });
    }
  }
  const three = readFileSync(PATHS.three, 'utf8');
  addTypes(three, 'three');
  families.push({ name: 'three', header: 'three.h', summary: (three.match(/^\/\*[\s\S]*?\*\//) || [''])[0].replace(/^\/\*+|\*+\/$/g, '').split('\n').map((l) => l.replace(/^\s*\* ?/, '').trimEnd()).join('\n').trim() });
  for (const f of parseFunctions(three)) {
    if (f.name.startsWith('t3__') || functions.has(f.name)) continue;
    functions.set(f.name, { ...f, family: 'three', header: 'three.h', sig: parseSignature(f.signature) });
  }
  // what the SDK's libraries define (api/symbols.txt, written by tools/bindgen/scan-symbols.mjs)
  const symbols = { cart: new Set(), native: new Set() };
  if (existsSync(PATHS.symbols)) for (const l of readFileSync(PATHS.symbols, 'utf8').split('\n')) {
    const m = l.match(/^(\w+) (cart|native|both)$/);
    if (!m) continue;
    if (m[2] !== 'native') symbols.cart.add(m[1]);
    if (m[2] !== 'cart') symbols.native.add(m[1]);
  }
  // structs some function takes (by value or by const pointer): they come back as tables too, so a default can be
  // changed and handed in again; a struct that is only ever a result may come back as plain numbers
  const inputTypes = new Set();
  for (const f of functions.values()) for (const p of f.sig?.params || []) if (!p.dims.length && (p.ptr === 0 || (p.ptr === 1 && p.isConst))) inputTypes.add(p.base);
  const model = { version, functions, types, macros, families, symbols, inputTypes, vectors: new Set(ov.vectors || []) };
  model.resolve = (d) => resolveType(model, d);
  return model;
}

/** Leaves of a struct that is nothing but numbers: [{ path, t }] or null. */
function flatLeaves(model, name, seen = new Set()) {
  const t = model.types.get(name);
  if (!t || t.kind !== 'struct' || seen.has(name)) return null;
  seen.add(name);
  const out = [];
  const add = (fields, prefix) => {
    for (const f of fields) {
      if (f.unsupported || f.fn || f.ptr || f.bits) return false;
      const dims = f.dims || [];
      if (dims.length > 1 || (dims.length === 1 && !/^\d+$/.test(dims[0]))) return false;
      const n = dims.length ? +dims[0] : 0;
      const paths = n ? Array.from({ length: n }, (_, i) => `${prefix}${f.name}[${i}]`) : [prefix + f.name];
      if (f.inline) { for (const p of paths) if (!add(f.inline, p + '.')) return false; continue; }
      const r = resolveType(model, { base: f.base, ptr: 0, dims: [] });
      if (r.k === 'num' || r.k === 'int' || r.k === 'bool') { for (const p of paths) out.push({ path: p, t: r }); continue; }
      if (r.k === 'flat' || r.k === 'struct') {
        const sub = flatLeaves(model, r.c, new Set(seen));
        if (!sub) return false;
        for (const p of paths) for (const l of sub) out.push({ path: `${p}.${l.path}`, t: l.t });
        continue;
      }
      return false;
    }
    return true;
  };
  return add(t.fields, '') && out.length ? out : null;
}

/**
 * What a C type is on the Lua side (the base type of a declarator, pointers aside):
 *   void | bool | int (c, enum?) | num (c) | node | handle (c) | value | flat (c, leaves) | struct (c) | opaque (c) | fn (def) | unknown
 * "flat" is a vector: a struct passed as plain numbers (the types overrides.mjs lists: up to 4 numbers, or up to 16 floats).
 */
export function resolveType(model, d) {
  let base = d.base;
  if (d.fn) return { k: 'fn', def: d.fn };
  if (base === 'void') return { k: 'void' };
  if (base === 'bool' || base === '_Bool') return { k: 'bool', c: 'bool' };
  if (INT_TYPES.has(base)) return { k: 'int', c: base };
  if (NUM_TYPES.has(base)) return { k: 'num', c: base };
  const t = model.types.get(base);
  if (!t) return { k: 'unknown', c: base };
  switch (t.kind) {
    case 'enum': return { k: 'int', c: base, enum: true };
    case 'alias': {
      if (t.to.ptr || t.to.dims.length) return { k: 'unknown', c: base };
      const r = resolveType(model, t.to);
      return r.k === 'int' || r.k === 'num' || r.k === 'bool' ? { ...r, c: base, alias: true } : r;
    }
    case 'handle': return base === 'cw_node' ? { k: 'node', c: base } : { k: 'handle', c: base };
    case 'opaque': return { k: 'opaque', c: base };
    case 'fn': return { k: 'fn', def: t, c: base };
    case 'struct': {
      if (base === 'cw_value') return { k: 'value', c: base };
      if (!t._flat) {
        t._flat = { leaves: null };
        const leaves = flatLeaves(model, base);
        if (model.vectors.has(base)) {
          if (!leaves || !(leaves.length <= 4 || (leaves.length <= 16 && leaves.every((l) => l.t.k === 'num' && l.t.c === 'float')))) throw new Error(`overrides.mjs lists ${base} as a vector, but it is not up to 4 numbers or up to 16 floats`);
          t._flat.leaves = leaves;
        } else if (leaves && leaves.length <= 8 && !model.inputTypes.has(base)) t._flat.out = leaves; // a pure result: plain numbers, no table made
      }
      return t._flat.leaves ? { k: 'flat', c: base, leaves: t._flat.leaves } : { k: 'struct', c: base, outLeaves: t._flat.out || null };
    }
  }
  return { k: 'unknown', c: base };
}

/** name -> reason, from api/exclusions.txt ("name: reason"; a leading ! marks a function left out on purpose). */
export function readExclusions(path = PATHS.exclusions) {
  const out = new Map();
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^(!?)(\w+):\s*(.+)$/);
    if (m) out.set(m[2], { policy: !!m[1], reason: m[3].trim() });
  }
  return out;
}

/** Functions bound by hand in player/bind.c: every H(name) in its tables. */
export function readHand(path = PATHS.hand) {
  const src = readFileSync(path, 'utf8');
  const out = new Map();
  for (const m of src.matchAll(/\bH\((\w+)\)/g)) out.set(m[1], true);
  return out;
}
