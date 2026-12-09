// tools/pack.mjs against the engine's own packing (no GPU): the cart it writes for Lantern Trail holds the same
// files, with the same bytes, as the engine's build writes for the same game on the same player (the engine's
// asset packer, its tools/stage-assets.mjs and tools/cart-controls.mjs, and wasmcart's pack tool, run here the
// way cw_add_app runs them), and its manifest says the same.
//
//   node tests/pack.mjs [--player <player.wasc>] [--control same|bytecode|missing-root|syntax|not-a-cart|windows-rename]
//
// Also: a release pack's .lua files are bytecode and everything else is unchanged; packing twice gives the same
// archive byte for byte; two packs in a row into one staging (dev then release, release then dev) give the second
// one's archive, with the packer renaming as on Windows (tests/windows-rename.c, on Linux); the tar reader the tools download with unpacks the engine SDK's own archive to the same
// asset packer the build fetched. Each --control runs one case that must fail and exits 1 when it does (as it
// must): tests/run.mjs static runs them all.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip, untar } from '../tools/lib/archive.mjs';
import { findCwpack, hostTarget } from '../tools/lib/release.mjs';
import { pack } from '../tools/pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const control = opt('control', null);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const game = join(ROOT, 'examples/lanterntrail');
const host = join(ROOT, 'deps/cartwheel-sdk', hostTarget()), cartSdk = join(ROOT, 'deps/cartwheel-sdk/cart-wgpu');
const dir = join(ROOT, 'out', `pack-test-${process.pid}`);
let failed = 0;
const say = (ok, line) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`); };
/** tests/windows-rename.c built into dir (LD_PRELOAD it: the asset packer then renames as on Windows), or null off Linux or with no C compiler */
const windowsRename = (into) => {
  if (process.platform !== 'linux') return null;
  const so = join(into, 'windows-rename.so');
  if (existsSync(so)) return so;
  const r = spawnSync('cc', ['-shared', '-fPIC', '-o', so, join(ROOT, 'tests/windows-rename.c'), '-ldl'], { encoding: 'utf8' });
  return r.status === 0 ? so : null;
};
const player = resolve(opt('player', ['dev', 'release'].map((k) => join(ROOT, 'build/player', `player-${k}.wasc`)).find((f) => existsSync(f)) || ''));
if (!existsSync(player)) { console.error('pack test: no player cart (./build.sh builds build/player/player-dev.wasc; or --player <file>)'); process.exit(2); }
mkdirSync(dir, { recursive: true });
try {
  // ── the controls: each must fail ──
  if (control === 'missing-root') {
    cpSync(join(ROOT, 'examples/glowyard'), join(dir, 'g'), { recursive: true, filter: (s) => !/[\\/](build|\.cwcache)$/.test(s) });
    writeFileSync(join(dir, 'g/roots.txt'), 'project.cwproj\nmain.cwscene\n');
    await pack({ game: join(dir, 'g'), player, out: join(dir, 'x.wasc') });
    process.exit(0);
  }
  if (control === 'syntax') {
    cpSync(join(ROOT, 'examples/glowyard'), join(dir, 'g'), { recursive: true, filter: (s) => !/[\\/](build|\.cwcache)$/.test(s) });
    writeFileSync(join(dir, 'g/main.lua'), readFileSync(join(dir, 'g/main.lua'), 'utf8') + '\nthis is not lua(\n');
    await pack({ game: join(dir, 'g'), player, release: true, out: join(dir, 'x.wasc') });
    process.exit(0);
  }
  if (control === 'windows-rename') {
    // the packer alone, twice into one directory with main.lua changed between: with Windows' rename it must stop
    // ("cannot write .../assets/main.lua"), as it did on Windows before tools/pack.mjs cleared its staging
    const shim = windowsRename(dir);
    if (!shim) { console.log('pack control windows-rename: needs Linux and a C compiler'); process.exit(0); }
    cpSync(join(ROOT, 'examples/glowyard'), join(dir, 'g'), { recursive: true, filter: (s) => !/[\\/](build|\.cwcache)$/.test(s) });
    const { cwpack, engineRoot } = await findCwpack();
    const packer = () => spawnSync(cwpack, ['--manifest', join(dir, 'g/roots.txt'), '--out', join(dir, 'out'), '--name', 'g', '--engine-root', engineRoot, '-q'],
      { encoding: 'utf8', env: { ...process.env, LD_PRELOAD: shim } });
    const one = packer();
    if (one.status !== 0) { console.log(`pack control windows-rename: the first pack failed: ${one.stderr}`); process.exit(0); }
    writeFileSync(join(dir, 'g/main.lua'), readFileSync(join(dir, 'g/main.lua'), 'utf8') + '\n-- changed\n');
    const two = packer();
    process.stdout.write(two.stderr);
    process.exit(two.status === 0 ? 0 : 1);
  }
  if (control === 'not-a-cart') {
    writeFileSync(join(dir, 'p.wasc'), 'not a cart');
    await pack({ game: join(ROOT, 'examples/glowyard'), player: join(dir, 'p.wasc'), out: join(dir, 'x.wasc'), work: join(dir, 'w') });
    process.exit(0);
  }

  // ── the engine's own packing of Lantern Trail onto this player ──
  const wasm = join(dir, 'cart.wasm');
  writeFileSync(wasm, readZip(player).get('cart.wasm').data());
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  run(join(host, 'bin/cwpack'), ['--manifest', join(game, 'roots.txt'), '--out', join(dir, 'ref'), '--name', 'lanterntrail', '--engine-root', cartSdk, '-q']);
  run('node', [join(cartSdk, 'tools/stage-assets.mjs'), join(dir, 'ref/assets'), join(dir, 'stage')]);
  const controls = run('node', [join(cartSdk, 'tools/cart-controls.mjs'), join(game, 'project.cwproj')]);
  const description = /^description *= *"(.*)"$/m.exec(readFileSync(join(game, 'project.cwproj'), 'utf8'))[1];
  run('node', [join(cartSdk, 'deps/wasmcart-wgpu/bin/wasmcart-pack.js'), '--wasm', wasm, '--name', 'lanterntrail', '--assets', join(dir, 'stage'), '--files',
    '--description', description, '--controls', controls, '--version', '0.4.0', '--output', join(dir, 'ref.wasc')]);

  // ── tools/pack.mjs, the same game on the same player ──
  const ours = await pack({ game, player, out: join(dir, 'ours.wasc'), work: join(dir, 'work') });
  const a = readZip(join(dir, 'ref.wasc')), b = readZip(ours.out);
  const names = [...new Set([...a.entries, ...b.entries].map((e) => e.name))].sort();
  let same = 0;
  const bad = [];
  for (const n of names) {
    const x = a.get(n), y = b.get(n);
    if (control === 'same' && n === 'assets/main.lua') { bad.push(`${n} (the control: one file changed)`); continue; }
    if (!x || !y) bad.push(`${n} only in ${x ? "the engine's" : "the tool's"}`);
    else if (n === 'manifest.json') {
      const [mx, my] = [x, y].map((e) => JSON.stringify(JSON.parse(e.data().toString('utf8'))));
      if (mx === my) same++; else bad.push(`manifest.json: ${mx} against ${my}`);
    } else if (sha(x.data()) === sha(y.data())) same++;
    else bad.push(`${n}: other bytes`);
  }
  say(!bad.length, `pack: the tool's cart for Lantern Trail against the engine's own packing: ${same} of ${names.length} files the same` + (bad.length ? `; ${bad.slice(0, 5).join('; ')}` : ' (the manifest by its values)'));

  // ── a release pack: the .lua files as bytecode, nothing else touched ──
  const rel = await pack({ game, player, release: true, out: join(dir, 'rel.wasc'), work: join(dir, 'work-rel') });
  const r = readZip(rel.out);
  const lua = r.entries.filter((e) => e.name.endsWith('.lua'));
  const isBytecode = (e) => e.data().subarray(0, 4).toString('latin1') === '\x1bLua';
  const byte = control === 'bytecode' ? b.entries.filter((e) => e.name.endsWith('.lua')).every(isBytecode) : lua.length > 0 && lua.every(isBytecode);
  const rest = r.entries.filter((e) => !e.name.endsWith('.lua')).every((e) => { const o = b.get(e.name); return o && sha(o.data()) === sha(e.data()); });
  say(byte && rest, `pack --release: ${lua.length} .lua files are bytecode${rest ? ', every other file as in the dev pack' : ', but another file differs from the dev pack'}` +
    (control === 'bytecode' ? ' (the control: the dev pack read as a release)' : ''));

  // ── the same input, the same archive ──
  const again = await pack({ game, player, out: join(dir, 'again.wasc'), work: join(dir, 'work2') });
  say(sha(readFileSync(again.out)) === sha(readFileSync(ours.out)), `pack: packing twice gives the same archive byte for byte (${sha(readFileSync(ours.out)).slice(0, 16)})`);

  // ── two packs in a row into one staging, dev then release and release then dev: on Windows the packer cannot
  //    rename a staged file over one that exists, so the second pack used to stop at the first changed file
  //    (assets/main.lua, source in one and bytecode in the other). On Linux the packer runs with Windows' rename
  //    (tests/windows-rename.c), elsewhere with its own. ──
  const shim = windowsRename(dir);
  const preload = process.env.LD_PRELOAD;
  if (shim) process.env.LD_PRELOAD = shim;
  try {
    for (const [first, second, want] of [[false, true, rel.out], [true, false, ours.out]]) {
      const w = join(dir, `work-twice-${second ? 'release' : 'dev'}`);
      await pack({ game, player, release: first, out: join(dir, 'first.wasc'), work: w });
      const twice = await pack({ game, player, release: second, out: join(dir, 'second.wasc'), work: w });
      say(sha(readFileSync(twice.out)) === sha(readFileSync(want)), `pack: ${first ? 'release' : 'dev'} then ${second ? 'release' : 'dev'} into one staging gives the ` +
        `${second ? 'release' : 'dev'} archive byte for byte${shim ? " (the packer with Windows' rename)" : ''}`);
    }
  } finally {
    if (shim) { if (preload === undefined) delete process.env.LD_PRELOAD; else process.env.LD_PRELOAD = preload; }
  }
  if (!shim) console.log("     (not Linux, or no C compiler: the packer runs with this system's own rename)");

  // ── the tar reader: the engine SDK's archive unpacks to the asset packer the build fetched ──
  const tgz = join(ROOT, 'deps/.dl', `${hostTarget()}-v${/cartwheel-sdk-([0-9.]+)-/.exec(readFileSync(join(ROOT, 'scripts/deps.lock'), 'utf8'))[1]}.tar.gz`);
  if (existsSync(tgz)) {
    untar(readFileSync(tgz), join(dir, 'sdk'), { strip: 1, filter: (p) => p.startsWith('bin/') || p.startsWith('deps/fonts/') });
    const got = join(dir, 'sdk/bin/cwpack');
    say(existsSync(got) && sha(readFileSync(got)) === sha(readFileSync(join(host, 'bin/cwpack'))), 'pack: the tools\' tar reader unpacks the engine SDK archive to the same asset packer');
  } else console.log(`     (no ${tgz}: the tar reader is not checked)`);
} catch (e) {
  if (control) { console.log(`pack control ${control}: ${e.message}`); failed = 1; } else { say(false, `pack: ${e.message}`); }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
