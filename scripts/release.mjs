#!/usr/bin/env node
// A release of this repository: its rules, its files and its notes. The release workflow
// (.github/workflows/release.yml) runs these on a pushed tag; they run the same on any machine.
//
//   node scripts/release.mjs check --tag v0.117.8-1     may this tag be released?
//   node scripts/release.mjs check --self-test          the rules against tags that must be refused (a static check)
//   node scripts/release.mjs assets --tag v0.117.8-1 [--out dist]
//                                                       the release's files, from this tree's builds
//   node scripts/release.mjs notes --tag v0.117.8-1     the release notes (CHANGELOG.md's section and what is attached)
//
// A version is the engine release it is built on plus an iteration: 0.117.8-1, 0.117.8-2, ...; a new engine
// release starts again at -1. So a tag is refused unless
//   - it reads v<engine>-<n>, n from 1 up, with no leading zero;
//   - <engine> is the engine SDK scripts/deps.lock pins (every cartwheel-sdk line and the API data);
//   - CHANGELOG.md has a section "## <engine>-<n>" (the release notes are that section).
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
//   cartwheel-lua-api-docs-<v>.zip      the generated Lua API reference (docs/api)
//   SHA256SUMS.txt
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeZip } from '../tools/lib/archive.mjs';
import { engineVersion, pins } from '../tools/lib/release.mjs';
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
 * @param {{ engine?: string, changelog?: string }} [against] the pinned engine and the changelog's text (this tree's by default)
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
  // and this tree itself: its changelog's newest section is a tag its pins accept
  const top = /^## \[?(\d+\.\d+\.\d+-\d+)\]?/m.exec(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'));
  const here = top ? checkTag(`v${top[1]}`) : { error: 'CHANGELOG.md has no "## <version>" section' };
  if (here.error) failed++;
  console.log(`${here.error ? 'FAIL' : 'ok  '} release: this tree's newest changelog section${top ? ` (${top[1]})` : ''} ${here.error ? `cannot be tagged: ${here.error}` : `can be tagged v${here.version} (engine ${here.engine} is the pinned SDK)`}`);
  process.exit(failed ? 1 : 0);
}

/** every file under dir (not build trees, caches, the fetched dependencies), as paths relative to ROOT */
function tree(dir, out = []) {
  for (const n of readdirSync(join(ROOT, dir)).sort()) {
    if (/^(build[^/]*|out|deps|node_modules|\.cwcache)$/.test(n) || n.startsWith('.pack-')) continue;
    const rel = `${dir}/${n}`, st = statSync(join(ROOT, rel));
    if (st.isDirectory()) tree(rel, out);
    else if (st.isFile()) out.push(rel);
  }
  return out;
}

async function assets(tag) {
  const t = checkTag(tag);
  if (t.error) { console.error(`release: ${t.error}`); process.exit(1); }
  const v = t.version, out = resolve(opt('out', join(ROOT, 'dist')));
  const players = { release: join(ROOT, 'build/player/player-release.wasc'), dev: join(ROOT, 'build/player/player-dev.wasc') };
  const luac = join(ROOT, 'build/tools/luac.wasm');
  for (const f of [players.release, players.dev, luac]) {
    if (!existsSync(f)) { console.error(`release: no ${f}: build both players first (./build.sh, then RELEASE=1 BUILD=build-rel ./build.sh)`); process.exit(1); }
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const names = { release: `cartwheel-lua-player-${v}.wasc`, dev: `cartwheel-lua-player-${v}-dev.wasc` };
  for (const k of ['release', 'dev']) copyFileSync(players[k], join(out, names[k]));
  // the examples, packed as anyone packs a game: onto the release player, bytecode
  for (const game of ['lanterntrail', 'glowyard', 'tramontane', 'pirates']) {
    await pack({ game: join(ROOT, 'examples', game), release: true, player: players.release, luac, out: join(out, `${game}-${v}.wasc`), work: join(ROOT, 'build', 'release-pack', game) });
  }
  // the tools: what a game maker needs besides Node (the players are their own files; this archive names them)
  const top = `cartwheel-lua-tools-${v}`;
  const meta = {
    version: v, engine: t.engine,
    players: Object.fromEntries(['release', 'dev'].map((k) => [k, { file: names[k], sha256: sha256(readFileSync(players[k])) }])),
  };
  const files = [
    ...['pack.mjs', 'dev.mjs', 'export-native.mjs', 'luac.mjs'].map((f) => `tools/${f}`),
    ...['archive.mjs', 'project.mjs', 'release.mjs', 'hosts.mjs', 'romdev.mjs'].map((f) => `tools/lib/${f}`),
    'scripts/deps.lock', 'README.md', 'CHANGELOG.md', 'LICENSE', 'docs/dev-loop.md', 'docs/packaging.md',
    ...tree('templates'), ...tree('examples/glowyard'),
  ];
  const entries = files.map((f) => ({ name: `${top}/${f}`, data: readFileSync(join(ROOT, f)), mode: /^tools\/[^/]+\.mjs$/.test(f) ? 0o755 : 0o644 }));
  entries.push({ name: `${top}/tools/luac.wasm`, data: readFileSync(luac) });
  entries.push({ name: `${top}/release.json`, data: Buffer.from(JSON.stringify(meta, null, 2) + '\n') });
  writeZip(join(out, `${top}.zip`), entries);
  writeZip(join(out, `cartwheel-lua-api-docs-${v}.zip`), tree('docs/api').map((f) => ({ name: `cartwheel-lua-api-docs-${v}/${f.slice('docs/'.length)}`, data: readFileSync(join(ROOT, f)) })));
  const made = readdirSync(out).sort();
  writeFileSync(join(out, 'SHA256SUMS.txt'), made.map((f) => `${sha256(readFileSync(join(out, f)))}  ${f}\n`).join(''));
  for (const f of [...made, 'SHA256SUMS.txt']) console.log(`${(statSync(join(out, f)).size / 1048576).toFixed(2).padStart(8)} MB  ${f}`);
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
    `- \`cartwheel-lua-tools-${v}.zip\`: the tools (pack a game, the dev loop, native export), the starter template and the docs. Needs Node 20 or later, nothing else.`,
    `- \`cartwheel-lua-player-${v}.wasc\` and \`cartwheel-lua-player-${v}-dev.wasc\`: the prebuilt player, release and dev. The tools download the one they need.`,
    `- \`lanterntrail-${v}.wasc\`, \`glowyard-${v}.wasc\`, \`tramontane-${v}.wasc\`, \`pirates-${v}.wasc\`: the example games, ready to run in any wasmcart host.`,
    `- \`cartwheel-lua-api-docs-${v}.zip\`: the Lua API reference.`,
    '',
    `Pin this exact tag (\`v${v}\`): tools that read versions as semver take the \`-${t.iteration}\` for a pre-release.`,
  ].join('\n'));
}

const cmd = argv[0];
if (cmd === 'check' && argv.includes('--self-test')) selfTest();
else if (cmd === 'check') {
  const r = checkTag(opt('tag', ''));
  if (r.error) { console.error(`release: ${r.error}`); process.exit(1); }
  console.log(`release: ${opt('tag')} is version ${r.version} on engine ${r.engine}, which is the pinned SDK`);
} else if (cmd === 'assets') await assets(opt('tag', ''));
else if (cmd === 'notes') notes(opt('tag', ''));
else {
  console.error('usage: node scripts/release.mjs check --tag <tag> | check --self-test | assets --tag <tag> [--out dist] | notes --tag <tag>');
  process.exit(2);
}
