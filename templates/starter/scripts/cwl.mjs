#!/usr/bin/env node
// The cartwheel-lua tools this game is built with: the release cartwheel-lua.lock names, downloaded once from that
// release (cartwheel-lua-tools-<version>.zip) into .cartwheel-lua/<version>/, then one of its tools run on this game.
// Node 20 or later, nothing else: no compiler, no engine source.
//
//   node scripts/cwl.mjs pack . [--release]          the cart (tools/pack.mjs)
//   node scripts/cwl.mjs dev . [--gpu gl|webgpu]     the dev loop on a romdev server (tools/dev.mjs)
//   node scripts/cwl.mjs export-native . [...]       native programs (tools/export-native.mjs)
//   node scripts/cwl.mjs path                        prints the tools' directory (for scripts that import from it)
//
// CWL_TOOLS=<dir> uses the tools in <dir> instead (a cartwheel-engine-lua checkout, or an unpacked tools archive).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'monteslu/cartwheel-engine-lua';

/** the cartwheel-lua release this game pins (cartwheel-lua.lock: `version = <engine>-<n>`) */
export function pinnedVersion() {
  const m = /^\s*version\s*=\s*(\d+\.\d+\.\d+-\d+)\s*$/m.exec(readFileSync(join(ROOT, 'cartwheel-lua.lock'), 'utf8'));
  if (!m) throw new Error('cartwheel-lua.lock names no version (version = <engine>-<n>, e.g. 0.121.0-1)');
  return m[1];
}

/** unpack a ZIP's entries under dir, without its top directory (stored and deflated entries) */
export function unzipTo(buf, dir) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('the tools archive is not a ZIP');
  for (let p = buf.readUInt32LE(eocd + 16), n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28);
    const el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + el + cl;
    const rel = name.split('/').slice(1).join('/');
    if (!rel || rel.endsWith('/') || rel.split('/').includes('..')) continue;
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(start, start + csize);
    const out = join(dir, ...rel.split('/'));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, method === 8 ? inflateRawSync(raw) : raw);
  }
}

/** the tools' directory: CWL_TOOLS, else the pinned release's, downloaded when it is not here yet */
export async function toolsDir() {
  if (process.env.CWL_TOOLS) {
    const d = resolve(process.env.CWL_TOOLS);
    if (!existsSync(join(d, 'tools', 'pack.mjs'))) throw new Error(`CWL_TOOLS=${d} holds no tools/pack.mjs`);
    return d;
  }
  const v = pinnedVersion(), dir = join(ROOT, '.cartwheel-lua', v);
  if (existsSync(join(dir, 'release.json'))) return dir;
  const url = `https://github.com/${REPO}/releases/download/v${v}/cartwheel-lua-tools-${v}.zip`;
  console.error(`downloading the cartwheel-lua ${v} tools: ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`cannot download ${url}: HTTP ${res.status} (is ${v} a cartwheel-lua release?)`);
  const tmp = `${dir}.part-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  unzipTo(Buffer.from(await res.arrayBuffer()), tmp);
  if (!existsSync(join(tmp, 'release.json'))) throw new Error(`${url} is not a cartwheel-lua tools archive (no release.json)`);
  rmSync(dir, { recursive: true, force: true });
  renameSync(tmp, dir);
  return dir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tool, ...args] = process.argv.slice(2);
  try {
    if (!tool) throw new Error('usage: node scripts/cwl.mjs <pack|dev|export-native|path> [args...]');
    const dir = await toolsDir();
    if (tool === 'path') { console.log(dir); process.exit(0); }
    const script = join(dir, 'tools', `${tool}.mjs`);
    if (!existsSync(script)) throw new Error(`the cartwheel-lua tools have no ${tool} (tools/${tool}.mjs)`);
    const r = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', cwd: process.cwd() });
    process.exit(r.status ?? 1);
  } catch (e) {
    console.error(`cwl: ${e.message}`);
    process.exit(1);
  }
}
