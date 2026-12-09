#!/usr/bin/env node
// Pack a Lua game into a cart: its .lua files and assets onto the prebuilt player. Plain Node: no compiler, no
// cmake, on Linux, macOS and Windows alike.
//
//   node tools/pack.mjs <game dir> [-o <game.wasc>] [--release]
//
// <game dir> holds project.cwproj (the game's settings), roots.txt (what it ships: main.lua, the other .lua files,
// the main scene; the asset packer follows the references from there) and the files themselves.
//
//   -o <file>            where the cart goes (default: <game dir>/build/<app>.wasc)
//   --release            the release player (optimized; a Lua error goes to the log) and the .lua files as bytecode.
//                        Without it: the dev player (a Lua error shows on screen) and the source, for the dev loop
//   --no-bytecode        with --release: pack the source all the same
//   --roots <file>       another list than <game dir>/roots.txt (a variant of the game)
//   --name <id>          the cart's name (default: `app` in project.cwproj, else the directory's name)
//   --version <semver>   the cart's version (default: `version` in project.cwproj, else 0.1.0)
//   --player <file>      the player cart to pack onto (default: one built in this checkout, else this release's,
//                        downloaded once; CWL_PLAYER names one too)
//   --cwpack <file>      the engine's asset packer (default: this checkout's, else the engine release's for this
//                        machine, downloaded once; CWL_CWPACK)
//   --luac <file>        the bytecode compiler, luac.wasm (CWL_LUAC)
//   --work <dir>         where the imported assets are staged (default: <game dir>/build/pack/<name>)
//   --depfile <file>     a Make depfile of everything the cart was made from (for a build system)
//   --json               the result as one JSON line;  -q: say nothing
//
// What it does: the engine's asset packer (cwpack, a program the engine release ships for each host) imports what
// roots.txt reaches into the staging directory, exactly as the engine's own build runs it; the cart is then written
// here: manifest.json (name, version, controls, description and art from project.cwproj, as the engine's build
// writes them), the player's cart.wasm copied as it is, and the assets with their list (cwfiles.txt). The same
// game gives the same cart on every machine.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip, writeZip } from './lib/archive.mjs';
import { normalizeVersion, readArtDir, readProject, semverProblem } from './lib/project.mjs';
import { findCwpack, findLuac, findPlayer } from './lib/release.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const VALUED = ['-o', '--roots', '--name', '--version', '--player', '--cwpack', '--luac', '--work', '--depfile'];

/**
 * @param {{ game: string, out?: string, release?: boolean, bytecode?: boolean, roots?: string, name?: string, version?: string,
 *   player?: string, cwpack?: string, luac?: string, work?: string, depfile?: string, say?: (line: string) => void }} o
 * @returns {Promise<{ out: string, name: string, version: string, files: number, bytes: number, player: string, kind: string, bytecode: boolean }>}
 */
export async function pack(o) {
  const say = o.say || (() => {});
  const game = resolve(o.game);
  if (!existsSync(game) || !statSync(game).isDirectory()) throw new Error(`${o.game} is not a directory`);
  const project = readProject(game);
  const rootsFile = resolve(game, o.roots || 'roots.txt');
  if (!existsSync(rootsFile)) throw new Error(`no ${relative(process.cwd(), rootsFile) || rootsFile}: the list of what the game ships (main.lua, the main scene, ...)`);
  if (dirname(rootsFile) !== game) throw new Error(`${o.roots}: a roots file sits in the game's directory (its paths are relative to it)`);
  const name = o.name || project.app || basename(game).toLowerCase().replace(/[^a-z0-9_]+/g, '_');
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name)) throw new Error(`"${name}" is no name for a cart: letters, digits, _ . - (set app = <name> in project.cwproj, or pass --name)`);
  const version = o.version || (project.version ? normalizeVersion(project.version) : '0.1.0');
  const bad = semverProblem(version);
  if (bad) throw new Error(`version "${version}" is not semver (${bad}): use 1.2.3 or 1.2.3-rc.1`);
  const kind = o.release ? 'release' : 'dev';
  const bytecode = !!o.release && o.bytecode !== false;
  const out = resolve(o.out || join(game, 'build', `${name}.wasc`));
  const work = resolve(o.work || join(game, 'build', 'pack', name));

  const playerFile = await findPlayer(kind, { given: o.player || process.env.CWL_PLAYER, say });
  const { cwpack, engineRoot } = await findCwpack({ given: o.cwpack || process.env.CWL_CWPACK, say });

  // the player's cart.wasm, and the ABI its manifest declares
  let wasm, abi;
  if (/\.wasm$/i.test(playerFile)) wasm = { name: 'cart.wasm', data: readFileSync(playerFile) }, abi = 4;
  else {
    const z = readZip(playerFile);
    const m = z.get('manifest.json'), w = z.get('cart.wasm');
    if (!m || !w) throw new Error(`${playerFile} is not a cart (no manifest.json or cart.wasm in it)`);
    abi = JSON.parse(m.data().toString('utf8')).abi;
    wasm = { name: 'cart.wasm', raw: w.raw(), method: w.method, crc: w.crc, size: w.size };
  }

  // the roots: as they are, or (bytecode) with each .lua root's source replaced by its compiled file
  const rootLines = readFileSync(rootsFile, 'utf8').split(/\r?\n/);
  const luaRoots = []; // [res path, source path relative to the game]
  for (const line of rootLines) {
    const s = line.trim();
    if (!s || s.startsWith('#') || s.startsWith('set ')) continue;
    const eq = s.indexOf(' = ');
    const res = eq < 0 ? s : s.slice(0, eq), src = eq < 0 ? s : s.slice(eq + 3);
    if (/\.lua$/.test(res)) luaRoots.push([res, src]);
  }
  if (!luaRoots.some(([res]) => res === 'main.lua')) throw new Error(`${basename(rootsFile)} lists no main.lua: the player runs the pack's main.lua`);
  for (const [, src] of luaRoots) if (!existsSync(join(game, src))) throw new Error(`${basename(rootsFile)} lists ${src}, which is not there`);
  let manifestFile = rootsFile, tempRoots = null;
  const deps = [rootsFile, join(game, 'project.cwproj'), playerFile, ...luaRoots.map(([, src]) => join(game, src))];
  rmSync(join(work, 'lua'), { recursive: true, force: true });
  if (bytecode && luaRoots.length) {
    const luac = findLuac(o.luac);
    const stage = join(work, 'lua');
    mkdirSync(stage, { recursive: true });
    // (each file under its res path: an error in a release names the file as the game's source does)
    const r = spawnSync(process.execPath, [join(HERE, 'luac.mjs'), '--luac', luac, '--root', game, '--out', stage, ...luaRoots.map(([, src]) => src)], { stdio: ['ignore', 'inherit', 'inherit'] });
    if (r.status !== 0) throw new Error('a .lua file did not compile (the message above names the line)');
    const rel = relative(game, stage);
    if (isAbsolute(rel)) throw new Error(`--work ${work} is on another drive than the game: the asset packer reads the compiled files by a path relative to the game`);
    const compiled = new Map(luaRoots.map(([res, src]) => [res, `${rel}/${src}`.replace(/\\/g, '/')]));
    tempRoots = join(game, `.pack-${name}-${process.pid}.roots.txt`);
    writeFileSync(tempRoots, rootLines.map((line) => {
      const s = line.trim();
      if (!s || s.startsWith('#') || s.startsWith('set ')) return line;
      const eq = s.indexOf(' = ');
      const res = eq < 0 ? s : s.slice(0, eq);
      return compiled.has(res) ? `${res} = ${compiled.get(res)}` : line;
    }).join('\n'));
    manifestFile = tempRoots;
  }

  // the engine's asset packer: what the roots reach, imported into <work>/assets
  mkdirSync(work, { recursive: true });
  // It writes each staged file to a temporary name and renames that over the old one, and a rename onto a file that
  // exists fails on Windows: a second pack into the same staging stopped at the first file that had changed
  // ("cwpack: cannot write .../assets/main.lua" for a release pack after a dev pack, whose main.lua is bytecode, and
  // for any pack after an edit). So the staging starts empty of what the packer writes; its import cache is the
  // game's .cwcache, not this directory.
  for (const f of ['assets', 'manifest.json', 'sources.txt']) rmSync(join(work, f), { recursive: true, force: true });
  const dep = join(work, 'cwpack.d');
  try {
    // the packer finds a directory by its last '/' alone, so Windows paths go to it with forward slashes
    const fwd = (p) => p.replace(/\\/g, '/');
    const r = spawnSync(cwpack, ['--manifest', fwd(manifestFile), '--out', fwd(work), '--name', name, '--engine-root', fwd(engineRoot), '-q', '--depfile', fwd(dep), '--dep-target', 'pack'],
      { stdio: ['ignore', 'inherit', 'inherit'] });
    if (r.error) throw new Error(`cannot run the asset packer ${cwpack}: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`the asset packer stopped (exit ${r.status ?? r.signal}): its message is above`);
  } finally {
    if (tempRoots) rmSync(tempRoots, { force: true });
  }
  if (existsSync(dep)) {
    const text = readFileSync(dep, 'utf8').replace(/\\\r?\n/g, ' ');
    for (const d of text.slice(text.indexOf(':') + 1).match(/(?:\\ |\S)+/g) || []) {
      const f = d.replace(/\\ /g, ' ');
      if (f !== tempRoots && !f.startsWith(join(work, 'lua'))) deps.push(f);
    }
  }

  // the assets as the cart carries them (names starting with a dot are not shipped), with their list
  const assets = join(work, 'assets'), files = [];
  const walk = (dir, base) => {
    for (const n of readdirSync(dir)) {
      if (n.startsWith('.')) continue;
      const full = join(dir, n), rel = base ? `${base}/${n}` : n, st = statSync(full);
      if (st.isDirectory()) walk(full, rel);
      else if (st.isFile() && rel !== 'cwfiles.txt') files.push(rel);
    }
  };
  walk(assets, '');
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const cwfiles = Buffer.from(files.join('\n') + (files.length ? '\n' : ''));

  const manifest = { name, version, abi, entry: 'cart.wasm' };
  if (project.controls) manifest.controls = project.controls;
  if (project.net.length) manifest.net = { domains: project.net };
  manifest.assets = 'assets/';
  if (project.title) manifest.title = project.title;
  if (project.description) manifest.description = project.description;
  if (project.author) manifest.author = project.author;
  let art = null;
  if (project.art) {
    try { art = readArtDir(resolve(game, project.art)); } catch (e) { throw new Error(`art = ${project.art} in project.cwproj: ${e.message}`); }
    manifest.art = art.manifest;
    deps.push(...art.files.map((f) => f.fullPath));
  }
  manifest.files = ['cwfiles.txt', ...files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const entries = [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) }, wasm];
  for (const f of art ? art.files : []) entries.push({ name: f.zipPath, data: readFileSync(f.fullPath), store: true });
  let bytes = 0;
  for (const f of manifest.files) {
    const data = f === 'cwfiles.txt' ? cwfiles : readFileSync(join(assets, ...f.split('/')));
    bytes += data.length;
    entries.push({ name: `assets/${f}`, data });
  }
  writeZip(out, entries);
  if (o.depfile) {
    const esc = (f) => f.replace(/\\/g, '/').replace(/ /g, '\\ ');
    writeFileSync(o.depfile, `${esc(out)}: ${[...new Set(deps)].map(esc).join(' ')}\n`);
  }
  return { out, name, version, files: manifest.files.length, bytes, size: statSync(out).size, player: playerFile, kind, bytecode };
}

/** the command line (node tools/pack.mjs ..., and cartwheel-lua pack ...) */
export async function cli(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const positional = argv.filter((a, i) => !a.startsWith('-') && !VALUED.includes(argv[i - 1]));
  const quiet = argv.includes('-q'), json = argv.includes('--json');
  if (argv.includes('-h') || argv.includes('--help') || positional.length !== 1) {
    console.error('usage: node tools/pack.mjs <game dir> [-o <game.wasc>] [--release] [--roots <file>] [--name <id>] [--version <semver>]\n' +
      '                           [--player <player.wasc>] [--cwpack <file>] [--luac <luac.wasm>] [--work <dir>] [--no-bytecode] [--json] [-q]\n' +
      'Packs a Lua game (project.cwproj, roots.txt, main.lua and its assets) onto the prebuilt player. No compiler needed.');
    process.exit(argv.includes('-h') || argv.includes('--help') ? 0 : 2);
  }
  try {
    const r = await pack({
      game: positional[0], out: opt('-o'), release: argv.includes('--release'), bytecode: !argv.includes('--no-bytecode'), roots: opt('--roots'),
      name: opt('--name'), version: opt('--version'), player: opt('--player'), cwpack: opt('--cwpack'), luac: opt('--luac'), work: opt('--work'),
      depfile: opt('--depfile'), say: quiet || json ? () => {} : (l) => console.error(l),
    });
    if (json) console.log(JSON.stringify(r));
    else if (!quiet) {
      console.log(`packed ${relative(process.cwd(), r.out) || r.out}: ${r.name} ${r.version}, ${r.files} files, ${(r.size / 1048576).toFixed(1)} MB, ` +
        `${r.kind} player${r.bytecode ? ', Lua as bytecode' : ''}`);
    }
  } catch (e) {
    console.error(`pack: ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await cli(process.argv.slice(2));
