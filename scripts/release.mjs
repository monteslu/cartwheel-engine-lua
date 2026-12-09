#!/usr/bin/env node
// A release of this repository: its rules, its files and its notes. The release workflow
// (.github/workflows/release.yml) runs these on a pushed tag; they run the same on any machine.
//
//   node scripts/release.mjs check --tag v0.117.8-1     may this tag be released?
//   node scripts/release.mjs check --self-test          the rules against tags that must be refused (a static check)
//   node scripts/release.mjs assets --tag v0.117.8-1 [--out dist]
//                                                       the release's files, from this tree's builds
//   node scripts/release.mjs system --tag v0.117.8-1 --system <system> --from dist [--engine <dir>] [--out dist]
//                                                       one system's archive (cartwheel-lua-<v>-<system>), from the
//                                                       files `assets` wrote: on that system's own machine
//   node scripts/release.mjs sums --dir dist            SHA256SUMS.txt over every file there
//   node scripts/release.mjs verify --tag v0.117.8-1 --dir dist
//                                                       every file the release must have is there, once, and in
//                                                       SHA256SUMS.txt with its hash: a missing system fails it
//   node scripts/release.mjs newest                     the tag of CHANGELOG.md's newest section
//   node scripts/release.mjs notes --tag v0.117.8-1     the release notes (CHANGELOG.md's section and what is attached)
//
// A version is the engine release it is built on plus an iteration: 0.117.8-1, 0.117.8-2, ...; a new engine
// release starts again at -1. So a tag is refused unless
//   - it reads v<engine>-<n>, n from 1 up, with no leading zero;
//   - <engine> is the engine SDK scripts/deps.lock pins (every cartwheel-sdk line and the API data);
//   - CHANGELOG.md has a section "## <engine>-<n>" (the release notes are that section);
//   - the game template (templates/starter/cartwheel-lua.lock) pins this very version, so a game made from the
//     release builds with it (in the static checks, only its engine part is held to the pinned engine).
//
// `assets` needs both players built (./build.sh and RELEASE=1 BUILD=build-rel ./build.sh leave them in
// build/player/) and the bytecode compiler (build/tools/luac.wasm). It writes:
//   cartwheel-lua-player-<v>.wasc       the release player (the engine, Lua with its JIT, the bindings, the programs)
//   cartwheel-lua-player-<v>-dev.wasc   the dev player (a Lua error shows on screen)
//   cartwheel-lua-tools-<v>.zip         tools/ (pack, dev loop, native export, the bytecode compiler), the starter
//                                       template, the docs, the pins, and release.json naming the players
//   lanterntrail-<v>.wasc               the example game, Lantern Trail, packed onto the release player
//   glowyard-<v>.wasc                   the second example, Glow Yard
//   tramontane-<v>.wasc                 the board example, Tramontane, against three computer seats
//   pirates-<v>.wasc                    the action example, Pirates
//   cartwheel-lua-android-<v>.zip       the Android player kit (scripts/android-player.sh leaves it in build/android/kit):
//                                       tools/export-native.mjs makes a game's APK from it with no compiler
//   cartwheel-lua-api-docs-<v>.zip      the generated Lua API reference (docs/api)
//   SHA256SUMS.txt
//
// `system` writes, for each of SYSTEMS (tools/lib/release.mjs: linux-x64, linux-arm64, macos-arm64, macos-x64,
// windows-x64), cartwheel-lua-<v>-<system>.tar.gz (.zip on Windows): everything a game maker needs on that system and
// nothing to install. In it, under cartwheel-lua-<v>-<system>/:
//   cartwheel-lua (.exe)    the command: Node (scripts/deps.lock pins it per system) as a single executable whose
//                           entry point (tools/sea-main.cjs) runs tools/cartwheel-lua.mjs beside it
//   tools/                  the tools as plain ES modules, and luac.wasm
//   player/                 both player carts;  engine/  the engine's asset packer for the system (bin/cwpack) and its
//                           fonts;  native/<target>/  wasmcart-native's player for the system
//   templates/starter, examples/glowyard, docs/ (docs/api: the API reference), README.md, AGENTS.md, CHANGELOG.md,
//   LICENSE, scripts/deps.lock, release.json
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { untar, unzip, writeTarGz, writeZip } from '../tools/lib/archive.mjs';
import { download, engineVersion, pins, SYSTEMS, systemArchive } from '../tools/lib/release.mjs';
import { pack } from '../tools/pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

/** CHANGELOG.md's section for a version: its lines under "## <version>", or null */
function changelogSection(version, text = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8')) {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^## \\[?${version.replace(/[.]/g, '\\.')}\\]?(\\s|$)`).test(l));
  if (at < 0) return null;
  let end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(at + 1, end).join('\n').trim();
}

/**
 * Why a tag may not be released, or null when it may.
 * @param {string} tag
 * @param {{ engine?: string, changelog?: string, template?: string, exact?: boolean }} [against] the pinned engine, the
 *   changelog's text and the template's cartwheel-lua.lock (this tree's by default); exact: the template must pin the
 *   tag's version itself, not only its engine (a release; the static checks hold the engine part alone)
 * @returns {{ error: string } | { version: string, engine: string, iteration: number }}
 */
export function checkTag(tag, against = {}) {
  const m = /^v(\d+\.\d+\.\d+)-([1-9]\d*)$/.exec(String(tag));
  if (!m) return { error: `the tag "${tag}" is not v<engine version>-<n> (such as v0.117.8-1; n counts from 1)` };
  const [, engine, n] = m;
  const pinned = against.engine ?? engineVersion();
  if (engine !== pinned) {
    return { error: `the tag ${tag} names engine ${engine}, and this tree is built on engine ${pinned} (scripts/deps.lock): a release carries the version of the engine it pins. ` +
      `Tag v${pinned}-<n>, or move the pins to ${engine} first` };
  }
  if (against.engine === undefined) {
    // every pin of the engine is the same release: the SDKs and the API data the bindings are generated from
    for (const [name, p] of pins()) {
      if ((name.startsWith('cartwheel-sdk:') || name === 'file:cartwheel-api' || name === 'src:cartwheel-engine') && p.version.replace(/^v/, '') !== pinned) {
        return { error: `scripts/deps.lock pins ${name} at ${p.version}, not the cart SDK's ${pinned}: every engine pin moves together` };
      }
    }
  }
  const version = `${engine}-${n}`;
  if (changelogSection(version, against.changelog) === null) return { error: `CHANGELOG.md has no section "## ${version}": a release's notes are its changelog section` };
  const lockText = against.template ?? (against.engine === undefined ? readFileSync(join(ROOT, 'templates/starter/cartwheel-lua.lock'), 'utf8') : null);
  if (lockText !== null) {
    const pin = /^\s*version\s*=\s*(\S+)\s*$/m.exec(lockText)?.[1];
    if (!pin) return { error: 'templates/starter/cartwheel-lua.lock names no version' };
    if (against.exact && pin !== version) return { error: `templates/starter/cartwheel-lua.lock pins ${pin}, not ${version}: a game made from this release must build with it (set version = ${version})` };
    if (!against.exact && pin.replace(/-\d+$/, '') !== engine) return { error: `templates/starter/cartwheel-lua.lock pins ${pin}, which is not on engine ${engine}: move it with the engine pins` };
  }
  return { version, engine, iteration: +n };
}

function selfTest() {
  const changelog = '# Changelog\n\n## 0.117.8-2\n\n- two\n\n## 0.117.8-1\n\n- one\n';
  const against = { engine: '0.117.8', changelog };
  let failed = 0;
  const expect = (tag, why) => {
    const r = checkTag(tag, against);
    const ok = why === null ? !r.error : !!r.error && why.test(r.error);
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} release ${why === null ? `accepts ${tag}` : `refuses ${tag}`}${ok ? (r.error ? `: ${r.error.slice(0, 110)}` : '') : `: got ${JSON.stringify(r)}`}`);
  };
  expect('v0.117.8-1', null);
  expect('v0.117.8-2', null);
  expect('v0.117.9-1', /names engine 0\.117\.9, and this tree is built on engine 0\.117\.8/); // another engine than the pinned SDK
  expect('v0.116.0-4', /names engine 0\.116\.0/);
  expect('v0.117.8', /is not v<engine version>-<n>/);   // no iteration
  expect('v0.117.8-0', /is not v<engine version>-<n>/); // iterations count from 1
  expect('v0.117.8-01', /is not v<engine version>-<n>/);
  expect('0.117.8-1', /is not v<engine version>-<n>/);
  expect('v0.117.8-3', /no section "## 0\.117\.8-3"/);  // no changelog section
  // a release's files: every system's archive must be there (a missing one, or one not in the sums, fails it)
  const want = expectedAssets('0.117.8-1');
  const sums = (names) => names.map((n) => `${'0'.repeat(64)}  ${n}`).join('\n');
  const expectFiles = (label, names, sumText, why) => {
    const errs = checkFiles('0.117.8-1', names, sumText, () => '0'.repeat(64));
    const ok = why === null ? !errs.length : errs.some((e) => why.test(e));
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} release files: ${label}${ok ? (errs.length ? `: ${errs[0].slice(0, 110)}` : '') : `: got ${JSON.stringify(errs)}`}`);
  };
  expectFiles('accepts every expected file', [...want, 'SHA256SUMS.txt'], sums(want), null);
  for (const sys of Object.keys(SYSTEMS)) {
    const without = want.filter((n) => n !== systemArchive('0.117.8-1', sys));
    expectFiles(`refuses a release without ${sys}`, [...without, 'SHA256SUMS.txt'], sums(without), new RegExp(`no ${systemArchive('0.117.8-1', sys).replace(/[.]/g, '\\.')}`));
  }
  expectFiles('refuses a file missing from SHA256SUMS.txt', [...want, 'SHA256SUMS.txt'], sums(want.slice(1)), /not in SHA256SUMS\.txt/);
  expectFiles('refuses a wrong hash in SHA256SUMS.txt', [...want, 'SHA256SUMS.txt'], sums(want).replace('0'.repeat(64), '1'.repeat(64)), /SHA256SUMS\.txt says/);
  // every system's archive has its pins (this tree's), and a lock without one is refused
  const here0 = systemPinProblems();
  if (here0.length) failed++;
  console.log(`${here0.length ? 'FAIL' : 'ok  '} release: every system's archive has its pins${here0.length ? `: ${here0.join('; ')}` : ` (${Object.keys(SYSTEMS).join(', ')})`}`);
  for (const drop of ['node:macos-x64', 'wasmcart-native:linux-aarch64', 'cartwheel-sdk:windows-x64']) {
    const lock = new Map(pins()); lock.delete(drop);
    const errs = systemPinProblems(lock), ok = errs.some((e) => e.includes(drop));
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} release: a lock without ${drop} is refused${ok ? `: ${errs[0].slice(0, 100)}` : ''}`);
  }
  const tpl = (v, exact) => ({ ...against, template: `version = ${v}\n`, exact });
  const expectT = (tag, a, why, what) => {
    const r = checkTag(tag, a);
    const ok = why === null ? !r.error : !!r.error && why.test(r.error);
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} release ${what}${ok ? (r.error ? `: ${r.error.slice(0, 110)}` : '') : `: got ${JSON.stringify(r)}`}`);
  };
  expectT('v0.117.8-2', tpl('0.117.8-2', true), null, 'accepts v0.117.8-2 with the template pinning 0.117.8-2');
  expectT('v0.117.8-2', tpl('0.117.8-1', true), /pins 0\.117\.8-1, not 0\.117\.8-2/, 'refuses v0.117.8-2 with the template pinning 0.117.8-1');
  expectT('v0.117.8-2', tpl('0.117.8-1', false), null, 'lets the static checks pass a template on the pinned engine');
  expectT('v0.117.8-2', tpl('0.116.0-3', false), /not on engine 0\.117\.8/, 'refuses a template pinning another engine');
  // this tree's own pins (every engine pin read from scripts/deps.lock, not a stand-in): the first release on the
  // pinned engine is accepted once its changelog section exists, and a tag of the engine the tree moved from is not
  const pinned = engineVersion();
  const expectTree = (tag, why, text) => {
    const r = checkTag(tag, text === undefined ? {} : { changelog: text });
    const ok = why === null ? !r.error : !!r.error && why.test(r.error);
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} release (this tree, engine ${pinned}) ${why === null ? `accepts ${tag}` : `refuses ${tag}`}${ok ? (r.error ? `: ${r.error.slice(0, 110)}` : '') : `: got ${JSON.stringify(r)}`}`);
  };
  expectTree(`v${pinned}-1`, null, `# Changelog\n\n## ${pinned}-1\n\n- one\n`);
  expectTree(`v${pinned}-1`, new RegExp(`no section "## ${pinned.replace(/[.]/g, '\\.')}-1"`), '# Changelog\n');
  if (pinned !== '0.117.8') {
    for (const n of [1, 5, 6]) expectTree(`v0.117.8-${n}`, new RegExp(`names engine 0\\.117\\.8, and this tree is built on engine ${pinned.replace(/[.]/g, '\\.')}`), `# Changelog\n\n## 0.117.8-${n}\n\n- one\n`);
  }
  // and this tree itself: its changelog's newest section is a tag its pins accept, or (right after the pins moved to
  // a new engine, before that release's section is written) one of an older engine, whose next tag is v<pinned>-1
  const text = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  const top = /^## \[?(\d+\.\d+\.\d+)-(\d+)\]?/m.exec(text);
  const older = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
  if (top && top[1] !== pinned && older(top[1], pinned) < 0) {
    console.log(`ok   release: this tree's newest changelog section (${top[1]}-${top[2]}) is of engine ${top[1]}; the pins moved to ${pinned}, so the next tag is v${pinned}-1 and \`check\` refuses it until CHANGELOG.md has its "## ${pinned}-1" section`);
  } else {
    const here = top ? checkTag(`v${top[1]}-${top[2]}`) : { error: 'CHANGELOG.md has no "## <version>" section' };
    if (here.error) failed++;
    console.log(`${here.error ? 'FAIL' : 'ok  '} release: this tree's newest changelog section${top ? ` (${top[1]}-${top[2]})` : ''} ${here.error ? `cannot be tagged: ${here.error}` : `can be tagged v${here.version} (engine ${here.engine} is the pinned SDK)`}`);
  }
  process.exit(failed ? 1 : 0);
}

/** every file under dir (not build trees, caches, the fetched dependencies), as paths relative to ROOT */
function tree(dir, out = []) {
  for (const n of readdirSync(join(ROOT, dir)).sort()) {
    if (/^(build[^/]*|out|deps|node_modules|\.cwcache|\.cartwheel-lua)$/.test(n) || n.startsWith('.pack-')) continue;
    const rel = `${dir}/${n}`, st = statSync(join(ROOT, rel));
    if (st.isDirectory()) tree(rel, out);
    else if (st.isFile()) out.push(rel);
  }
  return out;
}

async function assets(tag) {
  const t = checkTag(tag, { exact: true });
  if (t.error) { console.error(`release: ${t.error}`); process.exit(1); }
  const v = t.version, out = resolve(opt('out', join(ROOT, 'dist')));
  const players = { release: join(ROOT, 'build/player/player-release.wasc'), dev: join(ROOT, 'build/player/player-dev.wasc') };
  const luac = join(ROOT, 'build/tools/luac.wasm');
  for (const f of [players.release, players.dev, luac]) {
    if (!existsSync(f)) { console.error(`release: no ${f}: build both players first (./build.sh, then RELEASE=1 BUILD=build-rel ./build.sh)`); process.exit(1); }
  }
  const kit = join(ROOT, 'build/android/kit');
  if (!existsSync(join(kit, 'kit.json'))) { console.error(`release: no Android player kit in ${kit}: scripts/android-player.sh builds it`); process.exit(1); }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const names = { release: `cartwheel-lua-player-${v}.wasc`, dev: `cartwheel-lua-player-${v}-dev.wasc` };
  for (const k of ['release', 'dev']) copyFileSync(players[k], join(out, names[k]));
  // the Android player kit: a game's APK is made from it (tools/export-native.mjs --target android-arm64)
  const androidName = `cartwheel-lua-android-${v}.zip`;
  const kitFiles = [];
  const walkKit = (d, rel) => {
    for (const n of readdirSync(d).sort()) {
      const full = join(d, n), r = rel ? `${rel}/${n}` : n;
      if (statSync(full).isDirectory()) walkKit(full, r);
      else kitFiles.push({ name: `cartwheel-lua-android-${v}/${r}`, data: readFileSync(full), store: /\.so$/.test(n) });
    }
  };
  walkKit(kit, '');
  writeZip(join(out, androidName), kitFiles);
  // the examples, packed as anyone packs a game: onto the release player, bytecode
  for (const game of ['lanterntrail', 'glowyard', 'tramontane', 'pirates']) {
    await pack({ game: join(ROOT, 'examples', game), release: true, player: players.release, luac, out: join(out, `${game}-${v}.wasc`), work: join(ROOT, 'build', 'release-pack', game) });
  }
  // the tools: what a game maker needs besides Node (the players are their own files; this archive names them)
  const top = `cartwheel-lua-tools-${v}`;
  const meta = {
    version: v, engine: t.engine,
    players: Object.fromEntries(['release', 'dev'].map((k) => [k, { file: names[k], sha256: sha256(readFileSync(players[k])) }])),
    android: { file: androidName, sha256: sha256(readFileSync(join(out, androidName))) },
  };
  const files = [
    ...['cartwheel-lua.mjs', 'pack.mjs', 'dev.mjs', 'export-native.mjs', 'luac.mjs'].map((f) => `tools/${f}`),
    ...['archive.mjs', 'project.mjs', 'release.mjs', 'hosts.mjs', 'romdev.mjs'].map((f) => `tools/lib/${f}`),
    'scripts/deps.lock', 'README.md', 'AGENTS.md', 'CHANGELOG.md', 'LICENSE', 'docs/dev-loop.md', 'docs/packaging.md',
    ...tree('templates'), ...tree('examples/glowyard'),
  ];
  const entries = files.map((f) => ({ name: `${top}/${f}`, data: readFileSync(join(ROOT, f)), mode: /^tools\/[^/]+\.mjs$/.test(f) ? 0o755 : 0o644 }));
  entries.push({ name: `${top}/tools/luac.wasm`, data: readFileSync(luac) });
  entries.push({ name: `${top}/release.json`, data: Buffer.from(JSON.stringify(meta, null, 2) + '\n') });
  writeZip(join(out, `${top}.zip`), entries);
  writeZip(join(out, `cartwheel-lua-api-docs-${v}.zip`), tree('docs/api').map((f) => ({ name: `cartwheel-lua-api-docs-${v}/${f.slice('docs/'.length)}`, data: readFileSync(join(ROOT, f)) })));
  const made = readdirSync(out).sort();
  writeSums(out);
  for (const f of [...made, 'SHA256SUMS.txt']) console.log(`${(statSync(join(out, f)).size / 1048576).toFixed(2).padStart(8)} MB  ${f}`);
}

/** what a system's archive is made from, pinned for every system: why not, or [] */
export function systemPinProblems(lock = pins()) {
  const errs = [];
  for (const [sys, S] of Object.entries(SYSTEMS)) {
    if (!lock.has(`node:${sys}`)) errs.push(`scripts/deps.lock pins no node:${sys} (the Node its program is built on)`);
    if (!lock.has(`wasmcart-native:${S.native}`)) errs.push(`scripts/deps.lock pins no wasmcart-native:${S.native} (${sys}'s native player)`);
    if (S.sdk && !lock.has(`cartwheel-sdk:${S.sdk}`)) errs.push(`scripts/deps.lock pins no cartwheel-sdk:${S.sdk} (${sys}'s asset packer)`);
    if (!S.sdk && !lock.has('src:cartwheel-engine')) errs.push(`scripts/deps.lock pins no src:cartwheel-engine (${sys}'s asset packer is built from it)`);
  }
  const nodeVersions = new Set([...lock].filter(([k]) => k.startsWith('node:')).map(([, p]) => p.version));
  if (nodeVersions.size > 1) errs.push(`scripts/deps.lock pins Node at ${[...nodeVersions].join(' and ')}: one version for every system`);
  if (!lock.has('npm:postject')) errs.push('scripts/deps.lock pins no npm:postject');
  return errs;
}

/** every file a release attaches (SHA256SUMS.txt aside) */
export function expectedAssets(v) {
  return [
    `cartwheel-lua-player-${v}.wasc`, `cartwheel-lua-player-${v}-dev.wasc`, `cartwheel-lua-tools-${v}.zip`, `cartwheel-lua-api-docs-${v}.zip`,
    `cartwheel-lua-android-${v}.zip`,
    ...['lanterntrail', 'glowyard', 'tramontane', 'pirates'].map((g) => `${g}-${v}.wasc`),
    ...Object.keys(SYSTEMS).map((s) => systemArchive(v, s)),
  ];
}
/** what is wrong with a release's files: names (what is there), sumText (SHA256SUMS.txt), hashOf(name) */
export function checkFiles(v, names, sumText, hashOf) {
  const errs = [], have = new Set(names);
  const sums = new Map((sumText || '').split(/\r?\n/).filter(Boolean).map((l) => { const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(l); return m ? [m[2], m[1]] : [l, null]; }));
  if (!have.has('SHA256SUMS.txt')) errs.push('no SHA256SUMS.txt');
  for (const n of expectedAssets(v)) {
    if (!have.has(n)) { errs.push(`no ${n}: the release must carry it`); continue; }
    if (!sums.has(n)) errs.push(`${n} is not in SHA256SUMS.txt`);
    else if (sums.get(n) !== hashOf(n)) errs.push(`SHA256SUMS.txt says ${sums.get(n)} for ${n}, and it is ${hashOf(n)}`);
  }
  for (const n of names) if (n !== 'SHA256SUMS.txt' && !expectedAssets(v).includes(n)) errs.push(`${n} is not a file of this release`);
  return errs;
}
function writeSums(dir) {
  const made = readdirSync(dir).filter((f) => f !== 'SHA256SUMS.txt' && statSync(join(dir, f)).isFile()).sort();
  writeFileSync(join(dir, 'SHA256SUMS.txt'), made.map((f) => `${sha256(readFileSync(join(dir, f)))}  ${f}\n`).join(''));
  return made;
}
function verify(tag) {
  const t = checkTag(tag);
  if (t.error) { console.error(`release: ${t.error}`); process.exit(1); }
  const dir = resolve(opt('dir', join(ROOT, 'dist')));
  const names = readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile());
  const sumFile = join(dir, 'SHA256SUMS.txt');
  const errs = checkFiles(t.version, names, existsSync(sumFile) ? readFileSync(sumFile, 'utf8') : '', (n) => sha256(readFileSync(join(dir, n))));
  for (const e of errs) console.error(`release: ${e}`);
  if (errs.length) process.exit(1);
  console.log(`release: ${dir} has the ${expectedAssets(t.version).length} files of ${t.version} (${Object.keys(SYSTEMS).length} systems), each with its hash in SHA256SUMS.txt`);
}

/** every file under a directory: [relative path, full path] */
function walk(dir, base = '', out = []) {
  for (const n of readdirSync(dir).sort()) {
    const full = join(dir, n), rel = base ? `${base}/${n}` : n, st = statSync(full);
    if (st.isDirectory()) walk(full, rel, out);
    else if (st.isFile()) out.push([rel, full, st.mode]);
  }
  return out;
}

/** one system's archive (see the head of this file); run on that system (macOS: the program must be signed there) */
async function system(tag) {
  const t = checkTag(tag);
  if (t.error) { console.error(`release: ${t.error}`); process.exit(1); }
  const v = t.version, sys = opt('system', '');
  const S = SYSTEMS[sys];
  if (!S) { console.error(`release: --system is one of ${Object.keys(SYSTEMS).join(', ')}`); process.exit(2); }
  const from = resolve(opt('from', join(ROOT, 'dist'))), out = resolve(opt('out', from));
  const say = (l) => console.error(l);
  const fail = (m) => { console.error(`release: ${m}`); process.exit(1); };
  const top = `cartwheel-lua-${v}-${sys}`;
  const work = join(ROOT, 'build', 'system', sys);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const entries = []; // [archive path, data, mode]
  const add = (path, data, mode = 0o644) => entries.push({ name: `${top}/${path}`, data, mode });

  // the players and the bytecode compiler, as `assets` wrote them
  const players = { release: `cartwheel-lua-player-${v}.wasc`, dev: `cartwheel-lua-player-${v}-dev.wasc` };
  for (const k of ['release', 'dev']) if (!existsSync(join(from, players[k]))) fail(`no ${join(from, players[k])}: run \`assets\` first (or pass --from)`);
  const luac = opt('luac', join(ROOT, 'build/tools/luac.wasm'));
  if (!existsSync(luac)) fail(`no ${luac}: ./build.sh builds it (or pass --luac)`);
  for (const k of ['release', 'dev']) add(`player/${players[k]}`, readFileSync(join(from, players[k])));
  const meta = {
    version: v, engine: t.engine, system: sys,
    players: Object.fromEntries(['release', 'dev'].map((k) => [k, { file: players[k], sha256: sha256(readFileSync(join(from, players[k]))) }])),
  };
  // the Android player kit stays a file of the release (the tools download it when a game is exported for Android)
  // (--no-android: a push build, which makes no kit; a release always has it, and `verify` refuses one without it)
  const androidKit = `cartwheel-lua-android-${v}.zip`;
  if (!process.argv.includes('--no-android')) {
    if (!existsSync(join(from, androidKit))) fail(`no ${join(from, androidKit)}: run \`assets\` first (or pass --from)`);
    meta.android = { file: androidKit, sha256: sha256(readFileSync(join(from, androidKit))) };
  }

  // the tools, the template, the docs
  const files = [
    ...['cartwheel-lua.mjs', 'pack.mjs', 'dev.mjs', 'export-native.mjs', 'luac.mjs'].map((f) => `tools/${f}`),
    ...readdirSync(join(ROOT, 'tools/lib')).filter((f) => f.endsWith('.mjs')).sort().map((f) => `tools/lib/${f}`),
    'scripts/deps.lock', 'README.md', 'AGENTS.md', 'CHANGELOG.md', 'LICENSE', 'docs/dev-loop.md', 'docs/packaging.md',
    ...tree('templates'), ...tree('examples/glowyard'), ...tree('docs/api'),
  ];
  for (const f of files) add(f, readFileSync(join(ROOT, f)));
  add('tools/luac.wasm', readFileSync(luac));
  add('release.json', Buffer.from(JSON.stringify(meta, null, 2) + '\n'));

  // the engine's asset packer for the system: its SDK's, or one built from the engine's source
  let engineDir = opt('engine', null);
  if (!engineDir) {
    if (!S.sdk) fail(`the engine ships no SDK for ${sys}: build its asset packer (scripts/build-cwpack.sh <dir>) and pass --engine <dir>`);
    const pin = pins().get(`cartwheel-sdk:${S.sdk}`);
    if (!pin) fail(`scripts/deps.lock pins no cartwheel-sdk:${S.sdk}`);
    engineDir = join(work, 'engine');
    untar(await download(pin.url, pin.sha256, say), engineDir, { strip: 1, filter: (p) => p.startsWith('bin/cwpack') || p.startsWith('deps/fonts/') || p === 'LICENSE' || p === 'NOTICE' });
  }
  const cwexe = sys.startsWith('windows') ? 'cwpack.exe' : 'cwpack';
  if (!existsSync(join(engineDir, 'bin', cwexe))) fail(`no bin/${cwexe} in ${engineDir}`);
  for (const [rel, full] of walk(engineDir)) if (rel === `bin/${cwexe}` || rel.startsWith('deps/fonts/') || rel === 'LICENSE' || rel === 'NOTICE') add(`engine/${rel}`, readFileSync(full), rel.startsWith('bin/') ? 0o755 : 0o644);

  // wasmcart-native's player for the system
  const np = pins().get(`wasmcart-native:${S.native}`);
  if (!np) fail(`scripts/deps.lock pins no wasmcart-native:${S.native}`);
  const nd = join(work, 'native');
  const nbuf = await download(np.url, np.sha256, say);
  if (np.url.endsWith('.zip')) unzip(nbuf, nd); else untar(nbuf, nd);
  for (const [rel, full, mode] of walk(nd)) add(`native/${S.native}/${rel}`, readFileSync(full), mode & 0o111 || /\.(exe|dll|dylib|so)$/.test(rel) || /^wasmcart-run(\.exe)?$/.test(rel) ? 0o755 : 0o644);

  // the command: the pinned Node with tools/sea-main.cjs as its entry point
  const pinErrs = systemPinProblems();
  if (pinErrs.length) fail(pinErrs.join('; '));
  const nodePin = pins().get(`node:${sys}`);
  if (!nodePin) fail(`scripts/deps.lock pins no node:${sys}`);
  if (process.version !== nodePin.version) fail(`this is Node ${process.version}; the archive's program is Node ${nodePin.version}, and its entry point must be made by that same version: run this with Node ${nodePin.version}`);
  const nodeDir = join(work, 'node');
  const nodeBuf = await download(nodePin.url, nodePin.sha256, say);
  if (nodePin.url.endsWith('.zip')) unzip(nodeBuf, nodeDir, { strip: 1, filter: (p) => p === 'node.exe' || p === 'LICENSE' });
  else untar(nodeBuf, nodeDir, { strip: 1, filter: (p) => p === 'bin/node' || p === 'LICENSE' });
  const nodeExe = join(nodeDir, sys.startsWith('windows') ? 'node.exe' : 'bin/node');
  if (!existsSync(nodeExe)) fail(`${nodePin.url} holds no node program`);
  const prog = join(work, S.exe);
  copyFileSync(nodeExe, prog);
  const blob = join(work, 'sea.blob');
  writeFileSync(join(work, 'sea.json'), JSON.stringify({ main: join(ROOT, 'tools/sea-main.cjs'), output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }));
  let r = spawnSync(process.execPath, ['--experimental-sea-config', join(work, 'sea.json')], { stdio: 'inherit' });
  if (r.status !== 0) fail('node --experimental-sea-config failed');
  const mac = sys.startsWith('macos');
  if (mac) {
    if (process.platform !== 'darwin') fail(`${sys}: the program has to be signed again after the entry point goes in, which only a Mac does: build this archive on macOS`);
    r = spawnSync('codesign', ['--remove-signature', prog], { stdio: 'inherit' });
    if (r.status !== 0) fail('codesign --remove-signature failed');
  }
  const postjectPin = pins().get('npm:postject');
  if (!postjectPin) fail('scripts/deps.lock pins no npm:postject');
  const pj = join(work, 'postject');
  untar(await download(postjectPin.url, postjectPin.sha256, say), pj, { strip: 1, filter: (p) => p === 'dist/api.js' || p === 'LICENSE' });
  const { inject } = createRequire(import.meta.url)(join(pj, 'dist', 'api.js'));
  await inject(prog, 'NODE_SEA_BLOB', readFileSync(blob), { sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', ...(mac ? { machoSegmentName: 'NODE_SEA' } : {}) });
  if (mac) {
    r = spawnSync('codesign', ['--sign', '-', prog], { stdio: 'inherit' });
    if (r.status !== 0) fail('codesign --sign - failed');
  }
  add(S.exe, readFileSync(prog), 0o755);
  add('licenses/node-LICENSE.txt', readFileSync(join(nodeDir, 'LICENSE')));

  const file = join(out, systemArchive(v, sys));
  mkdirSync(out, { recursive: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (S.ext === 'zip') writeZip(file, entries.map((e) => ({ ...e, store: /\.(wasc|zip|gz)$/.test(e.name) })));
  else writeTarGz(file, entries);
  rmSync(work, { recursive: true, force: true });
  console.log(`${(statSync(file).size / 1048576).toFixed(2).padStart(8)} MB  ${systemArchive(v, sys)}`);
}

function notes(tag) {
  const t = checkTag(tag);
  if (t.error) { console.error(`release: ${t.error}`); process.exit(1); }
  const v = t.version;
  console.log([
    `Built on cartwheel engine ${t.engine} (the engine release this version pins; \`-${t.iteration}\` is its iteration on that engine).`,
    '',
    changelogSection(v),
    '',
    '## Files',
    '',
    '**Start here**: the archive for your system has everything (the `cartwheel-lua` command, the native player, the asset packer, both player carts, the starter template and the docs); unpack it and run `cartwheel-lua new mygame`. Nothing else to install.',
    '',
    ...Object.keys(SYSTEMS).map((s) => `- \`${systemArchive(v, s)}\``),
    '',
    `- \`cartwheel-lua-tools-${v}.zip\`: the tools (pack a game, the dev loop, native export), the starter template and the docs. Needs Node 20 or later, nothing else.`,
    `- \`cartwheel-lua-player-${v}.wasc\` and \`cartwheel-lua-player-${v}-dev.wasc\`: the prebuilt player, release and dev. The tools download the one they need.`,
    `- \`lanterntrail-${v}.wasc\`, \`glowyard-${v}.wasc\`, \`tramontane-${v}.wasc\`, \`pirates-${v}.wasc\`: the example games, ready to run in any wasmcart host.`,
    `- \`cartwheel-lua-android-${v}.zip\`: the Android player (wasmcart-android on wasmcart-native's host, prebuilt): the tools make a game's APK from it with the Android SDK's build tools and a JDK, no compiler.`,
    `- \`cartwheel-lua-api-docs-${v}.zip\`: the Lua API reference.`,
    '',
    `Pin this exact tag (\`v${v}\`): tools that read versions as semver take the \`-${t.iteration}\` for a pre-release.`,
  ].join('\n'));
}

const cmd = argv[0];
if (cmd === 'check' && argv.includes('--self-test')) selfTest();
else if (cmd === 'check') {
  const r = checkTag(opt('tag', ''), { exact: true });
  if (r.error) { console.error(`release: ${r.error}`); process.exit(1); }
  console.log(`release: ${opt('tag')} is version ${r.version} on engine ${r.engine}, which is the pinned SDK`);
} else if (cmd === 'assets') await assets(opt('tag', ''));
else if (cmd === 'system') await system(opt('tag', ''));
else if (cmd === 'sums') { const d = resolve(opt('dir', join(ROOT, 'dist'))); console.log(`SHA256SUMS.txt over ${writeSums(d).length} files in ${d}`); }
else if (cmd === 'verify') verify(opt('tag', ''));
else if (cmd === 'newest') { // the tag of CHANGELOG.md's newest section (CI names its archives with it)
  const top = /^## \[?(\d+\.\d+\.\d+-\d+)\]?/m.exec(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'));
  if (!top) { console.error('release: CHANGELOG.md has no "## <version>" section'); process.exit(1); }
  console.log(`v${top[1]}`);
}
else if (cmd === 'notes') notes(opt('tag', ''));
else {
  console.error('usage: node scripts/release.mjs check --tag <tag> | check --self-test | assets --tag <tag> [--out dist] |\n' +
    '  system --tag <tag> --system <system> [--from dist] [--engine <dir>] [--out dist] | sums --dir dist | verify --tag <tag> --dir dist | notes --tag <tag>');
  process.exit(2);
}
