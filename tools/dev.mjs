#!/usr/bin/env node
// The dev loop: run a game's player cart and keep it in step with the game's .lua files. Save a file and the
// running game takes it within a second, where it was: the files run again, `persist` and the nodes stay
// (docs/dev-loop.md).
//
//   node tools/dev.mjs <game dir> [--host romdev|native] [--gpu gl|webgpu] [--app <name>] [--cart <file.wasc>]
//
// The cart it runs: --cart, else one the repository's build made for the game (build/cart-wgpu/carts/<app>.wasc),
// else the game is packed here onto the dev player (tools/pack.mjs: no compiler; --roots <file> names another list
// than roots.txt) into build/<app>.wasc.
//
//   --host romdev   (default) the romdev server at ROMDEV_URL (http://127.0.0.1:7331). The cart advances when
//                   stepped: --play steps it in real time; without it the game stands still between reloads
//                   (one frame per reload), which is what a check wants. --frames N runs N frames first.
//   --host native   wasmcart-native: --player <wasmcart-run> (or WASMCART_RUN), in a window; --headless for none.
//   --app <name>    which of the game's carts (default: `app` in project.cwproj; e.g. lanterntrail_auto)
//   --shots <dir>   save the first frame after every reload there (reload-<n>.png; .ppm on native)
//   --json          one JSON line per event on stdout instead of text: ready, reload, error, shot, exit
//   --seed <n>      romdev: load the cart deterministically (checks)
//   --once          leave after the first reload (or error): for scripts
//
// While it runs it reads requests on stdin, one a line: `step <n>`, `shot <file>`, `cmd <debug request>`,
// `fields [prefix ...]` (the debug fields, those whose names start so), `push` (send every file again), `quit`.
//
// What it sends: the .lua files under the game directory that the cart packs (others, like a variant's extra
// file, are left alone unless they are created while it runs), each as it is on disk when it changes. A file
// that does not compile, or code that fails, is reported with its file and line; the game keeps running the
// code it had, and shows the error until a save that works.
import { existsSync, readdirSync, readFileSync, statSync, watch, mkdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { NativeHost, RomdevHost } from './lib/hosts.mjs';
import { readProject } from './lib/project.mjs';
import { pack } from './pack.mjs';

const argv = process.argv.slice(2);
const flags = new Set(['play', 'headless', 'json', 'once', 'verbose']);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const has = (n) => argv.includes('--' + n);
const dir = argv.find((a, i) => !a.startsWith('--') && (i === 0 || !argv[i - 1].startsWith('--') || flags.has(argv[i - 1].slice(2))));
if (!dir || !existsSync(join(dir, 'project.cwproj'))) {
  console.error('usage: node tools/dev.mjs <game dir> [--host romdev|native] [--gpu gl|webgpu] [--app <name>] [--play] [--shots <dir>] [--json]\n(the game directory holds project.cwproj and main.lua)');
  process.exit(2);
}
const ROOT = resolve(dir);
const hostName = opt('host', 'romdev'), gpu = opt('gpu', hostName === 'native' ? 'webgpu' : 'gl');
const app = opt('app', readProject(ROOT).app);
if (!app) { console.error('project.cwproj names no app (app = <name>): pass --app <name>'); process.exit(2); }
let cart = opt('cart', null) ? resolve(opt('cart')) : join(ROOT, 'build/cart-wgpu/carts', `${app}.wasc`);
if (!opt('cart', null) && !existsSync(cart)) {
  // not a game this repository's build made a cart for: pack it onto the dev player now
  try {
    cart = (await pack({ game: ROOT, name: app, roots: opt('roots', undefined), say: (l) => console.error(l) })).out;
  } catch (e) { console.error(`dev: ${e.message}`); process.exit(2); }
}
const shots = opt('shots', null) && resolve(opt('shots'));
const json = has('json');
const t0 = performance.now();
const say = (event, o, text) => {
  if (json) console.log(JSON.stringify({ event, t: +(performance.now() - t0).toFixed(1), ...o }));
  else console.log(`${new Date().toTimeString().slice(0, 8)} ${text}`);
};
if (!existsSync(cart)) { console.error(`no cart ${cart}: build it first (./build.sh), or pass --cart`); process.exit(2); }
if (shots) mkdirSync(shots, { recursive: true });

// ---- the game's .lua files
const SKIP = /^(build[^/]*|out|deps|tests|node_modules|\..*)$/;
function luaFiles(d = ROOT, out = []) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (SKIP.test(e.name)) continue;
    const p = join(d, e.name);
    if (e.isDirectory()) luaFiles(p, out);
    else if (e.name.endsWith('.lua')) out.push(relative(ROOT, p).split(sep).join('/'));
  }
  return out.sort();
}
const read = (name) => { try { return readFileSync(join(ROOT, name)); } catch { return null; } };

// ---- the host
const host = hostName === 'native'
  ? await NativeHost.start({ cart, gpu, player: opt('player', process.env.WASMCART_RUN), headless: has('headless'), log: has('verbose') ? (l) => console.error(l) : null })
  : await RomdevHost.start({ cart, gpu, seed: opt('seed', null) === null ? null : +opt('seed'), session: opt('session', `dev-${app}`) });
let chain = Promise.resolve(); // one request at a time
const serial = (fn) => (chain = chain.then(fn, fn));
if (+opt('frames', 0)) await host.step(+opt('frames', 0));

// which files the cart packs: those are the ones kept in step (plus any made while this runs)
const atStart = luaFiles();
const tracked = new Map(); // name -> the bytes last sent (null: as packed)
for (let i = 0; i < atStart.length; i += 20) {
  const names = atStart.slice(i, i + 20);
  const { has: got } = await host.command(`lua_has ${names.join(' ')}`);
  names.forEach((n, k) => { if (got[k]) tracked.set(n, null); });
}
const ignored = atStart.filter((n) => !tracked.has(n));
if (!tracked.has('main.lua')) { console.error(`${cart} packs no main.lua: is it a Lua player cart of this game?`); await host.close(); process.exit(2); }

let count = 0;
/** send what changed (or everything tracked, when all); returns the event */
async function push(names, since, all = false) {
  const files = [];
  for (const n of names) {
    const data = read(n);
    if (!data) { if (tracked.get(n)) { files.push({ name: n, data: null }); tracked.set(n, null); } continue; }
    if (!all && tracked.get(n) && data.equals(tracked.get(n))) continue;
    files.push({ name: n, data });
    tracked.set(n, data);
  }
  if (!files.length) return null;
  const n = ++count;
  const shotFile = shots ? join(shots, `reload-${n}.${host.name === 'native' ? 'ppm' : 'png'}`) : null;
  const t1 = performance.now();
  const r = await host.push(files, { shot: shotFile });
  const t2 = performance.now();
  if (host.name === 'romdev') { // the cart stands still until stepped: one frame shows the change
    if (!has('play')) await host.step(1);
    if (shotFile) await host.shot(shotFile);
  }
  const t3 = performance.now();
  const ms = { wait: +(t1 - since).toFixed(1), send: +(t2 - t1).toFixed(1), screen: +(t3 - t2).toFixed(1), total: +(t3 - since).toFixed(1) };
  const list = files.map((f) => f.name);
  if (r.ok) say('reload', { n, files: list, ms, reply: r.reply, shot: shotFile }, `reloaded ${list.join(', ')} in ${ms.total.toFixed(0)} ms (generation ${r.reply.generation})`);
  else say('error', { n, files: list, ms, error: r.error, shot: shotFile }, `ERROR ${r.error}\n         the game keeps running the code it had; save again to retry`);
  if (has('once')) setImmediate(quit);
  return r;
}

// the files changed since the cart was built go first, so the game is the one on disk
const built = statSync(cart).mtimeMs;
const stale = [...tracked.keys()].filter((n) => statSync(join(ROOT, n)).mtimeMs > built);
say('ready', { host: host.name, gpu, cart, session: host.session, files: [...tracked.keys()], ignored, stale },
  `${app} on ${host.name} (${gpu})${host.session ? `, romdev session ${host.session}` : ''}: watching ${tracked.size} file(s)${ignored.length ? `; not in this cart: ${ignored.join(', ')}` : ''}`);
if (stale.length) await serial(() => push(stale, performance.now()));

// ---- watch
let pending = new Set(), timer = null, first = 0;
function changed(file) {
  if (!file || !file.endsWith('.lua')) return;
  const name = file.split(sep).join('/');
  if (name.split('/').slice(0, -1).some((part) => SKIP.test(part))) return;
  if (!tracked.has(name)) {
    if (atStart.includes(name)) return; // a file this cart does not pack
    tracked.set(name, null); // made while running: the game's now
  }
  if (!pending.size) first = performance.now();
  pending.add(name);
  clearTimeout(timer);
  timer = setTimeout(() => { // an editor's save is several events: wait for it to end
    const names = [...pending], since = first;
    pending = new Set();
    serial(() => push(names, since)).catch((e) => { console.error(e.message); quit(1); });
  }, 20);
}
// Linux: one watch per directory. Node's recursive watch there watches each file, and loses a file an editor
// saves by writing a new one and renaming it over the old (the next saves were never seen); a directory's watch
// sees every file in it, replaced or not. macOS and Windows watch a tree natively.
const watchers = new Map();
function watchDir(rel) {
  if (watchers.has(rel)) return;
  let w;
  try {
    w = watch(rel ? join(ROOT, rel) : ROOT, (_ev, f) => {
      if (!f) return;
      const p = rel ? `${rel}/${f}` : String(f);
      if (!SKIP.test(String(f))) { try { if (statSync(join(ROOT, p)).isDirectory()) { watchDir(p); return; } } catch { /* gone */ } }
      changed(p);
    });
  } catch { return; } // a directory gone already
  watchers.set(rel, w);
  for (const e of readdirSync(rel ? join(ROOT, rel) : ROOT, { withFileTypes: true })) if (e.isDirectory() && !SKIP.test(e.name)) watchDir(rel ? `${rel}/${e.name}` : e.name);
}
if (process.platform === 'linux') watchDir('');
else watchers.set('', watch(ROOT, { recursive: true }, (_ev, file) => changed(file)));

// ---- real time on romdev
let playing = has('play') && host.name === 'romdev';
(async () => {
  while (playing) {
    const t = performance.now();
    await serial(() => (playing ? host.step(6) : null)).catch(() => { playing = false; });
    await new Promise((r) => setTimeout(r, Math.max(0, 100 - (performance.now() - t))));
  }
})();

// ---- requests on stdin
let quitting = false;
async function quit(code = 0) {
  if (quitting) return;
  quitting = true;
  playing = false;
  for (const w of watchers.values()) w.close();
  await chain.catch(() => {});
  await host.close().catch(() => {});
  say('exit', {}, 'stopped');
  process.exit(code);
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const [verb, ...rest] = line.trim().split(' ');
  const arg = rest.join(' ');
  if (verb === 'quit') return quit();
  serial(async () => {
    try {
      if (verb === 'step') { await host.step(+arg || 1); say('step', { frame: host.frame }, `frame ${host.frame ?? ''}`); }
      else if (verb === 'shot') say('shot', { shot: await host.shot(arg) }, `shot ${arg}`);
      else if (verb === 'cmd') { const reply = await host.command(arg); say('reply', { reply }, JSON.stringify(reply)); }
      else if (verb === 'fields') {
        const all = await host.fields(), pre = rest.filter(Boolean);
        const fields = Object.fromEntries(Object.entries(all).filter(([k]) => k !== 'host.lua.inbox' && (!pre.length || pre.some((p) => k.startsWith(p)))));
        say('fields', { fields }, JSON.stringify(fields));
      }
      else if (verb === 'push') await push([...tracked.keys()], performance.now(), true);
      else if (verb) console.error(`unknown request "${verb}": step <n>, shot <file>, cmd <debug request>, fields [prefix ...], push, quit`);
    } catch (e) { say('error', { error: e.message }, `ERROR ${e.message}`); }
  });
});
process.on('SIGINT', () => quit());
process.on('SIGTERM', () => quit());
