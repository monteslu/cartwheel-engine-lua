#!/usr/bin/env node
// tools/export-native.mjs --release makes every package a game's release attaches, and each carries the very cart
// it was given: the starter template packed onto this tree's player, exported to the .wasc, Linux (.tar.gz, and the
// AppImage where mksquashfs is), Windows, macOS (both) and, where the Android player kit and the Android SDK's build
// tools are, Android; then the template's own package check (templates/starter/tests/contents.mjs) over them, run
// with this tree's tools as a game made from the template runs it with a release's.
//
//   node tests/export.mjs [--control other-cart]
//
// Control (must fail): the Windows package exported from another game's cart into the same release.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportNative } from '../tools/export-native.mjs';
import { pack } from '../tools/pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const control = argv.includes('--control') ? argv[argv.indexOf('--control') + 1] : null;
const out = join(ROOT, 'out', 'export-test'), rel = join(out, 'release');
rmSync(out, { recursive: true, force: true });
const player = ['release', 'dev'].map((k) => join(ROOT, 'build', 'player', `player-${k}.wasc`)).find(existsSync);
if (!player) { console.log('FAIL export: no player built (./build.sh)'); process.exit(1); }
const tpl = join(ROOT, 'templates', 'starter');
const cart = (await pack({ game: tpl, release: true, player, out: join(out, 'mygame.wasc'), work: join(out, 'pack') })).out;

const targets = ['wasc', 'linux-x64', 'linux-arm64', 'windows-x64', 'macos-arm64', 'macos-x64'];
const skipped = [];
const appimage = !spawnSync('mksquashfs', ['-version'], { stdio: 'ignore' }).error;
if (!appimage) skipped.push('the AppImages (no mksquashfs here)');
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(process.env.HOME || '', 'Android', 'Sdk');
if (existsSync(join(ROOT, 'build', 'android', 'kit', 'kit.json')) && existsSync(join(sdk, 'build-tools'))) targets.push('android-arm64');
else skipped.push('the APK (no Android player kit or no Android SDK here)');
let made;
try {
  made = await exportNative({ cart, targets, release: true, project: tpl, appimage, out: rel });
} catch (e) { console.log(`FAIL export: ${e.message}`); process.exit(1); }
console.log(`ok   export --release: ${made.flatMap((m) => m.files).map((f) => f.slice(rel.length + 1)).join(', ')}${skipped.length ? ` (not made: ${skipped.join('; ')})` : ''}`);
if (control === 'other-cart') {
  const other = (await pack({ game: join(ROOT, 'examples', 'glowyard'), release: true, player, out: join(out, 'other.wasc'), work: join(out, 'pack-other') })).out;
  await exportNative({ cart: other, targets: ['windows-x64'], release: true, project: tpl, name: 'mygame', version: '0.1.0', out: rel });
}
const only = made.map((m) => m.target).filter((t) => t !== 'wasc').join(',');
const r = spawnSync(process.execPath, [join(tpl, 'tests', 'contents.mjs'), rel, '--only', only], { encoding: 'utf8', env: { ...process.env, CWL_TOOLS: ROOT } });
process.stdout.write(r.stdout.split('\n').filter(Boolean).map((l) => `${l.replace(/^(ok  |FAIL) /, '$1 export: ')}\n`).join('') + r.stderr);
if (r.status === 0) rmSync(out, { recursive: true, force: true });
process.exit(r.status === 0 ? 0 : 1);
