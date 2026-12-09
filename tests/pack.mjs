// tools/pack.mjs against the engine's own packing (no GPU): the cart it writes for Lantern Trail holds the same
// files, with the same bytes, as the engine's build writes for the same game on the same player (the engine's
// asset packer, its tools/stage-assets.mjs and tools/cart-controls.mjs, and wasmcart's pack tool, run here the
// way cw_add_app runs them), and its manifest says the same.
//
//   node tests/pack.mjs [--player <player.wasc>] [--control same|bytecode|missing-root|syntax|not-a-cart]
//
// Also: a release pack's .lua files are bytecode and everything else is unchanged; packing twice gives the same
// archive byte for byte; the tar reader the tools download with unpacks the engine SDK's own archive to the same
// asset packer the build fetched. Each --control runs one case that must fail and exits 1 when it does (as it
// must): tests/run.mjs static runs them all.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip, untar } from '../tools/lib/archive.mjs';
import { hostTarget } from '../tools/lib/release.mjs';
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
