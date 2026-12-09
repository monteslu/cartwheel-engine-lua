#!/usr/bin/env node
// A Linux package, launched as a player starts it, headless: the AppImage itself (its AppRun, the link it makes in
// the user's data directory) and the .tar.gz's launcher, on WebGPU and on GL (WASMCART_NO_WGPU=1). Each must draw
// the game: frame 240 saved by the player (--shot), a real picture. Control, which must fail: the .tar.gz with its
// cart cut short. Needs a GPU, or Mesa's software drivers (llvmpipe for GL, lavapipe for Vulkan), as CI has.
//
//   node tests/launch.mjs <out/release dir> [--gpu gl|webgpu|both] [--arch x64|arm64]
//
// macOS and Windows packages are not launched here (no headless GPU on those CI machines): CI checks their
// contents and the macOS signature (tests/contents.mjs).
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, lstatSync, rmSync, truncateSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { look } from './lib/image.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const dir = resolve(argv.find((a, i) => !a.startsWith('-') && !['--gpu', '--arch'].includes(argv[i - 1])) || join(ROOT, 'out', 'release'));
const gpus = opt('--gpu', 'both') === 'both' ? ['webgpu', 'gl'] : [opt('--gpu')];
const arch = opt('--arch', process.arch === 'arm64' ? 'arm64' : 'x64');
const project = readFileSync(join(ROOT, 'project.cwproj'), 'utf8');
const appId = /^\s*app_id\s*=\s*(\S+)/m.exec(project)?.[1];
const FRAME = 240;
const work = join(ROOT, 'out', 'launch');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

let failed = 0;
const say = (ok, line) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`); return ok; };

/** run a program until it saves frame FRAME (then stop it) or gives up; the picture, or why there is none */
function launch(cmd, args, env, shot, label) {
  return new Promise((done) => {
    let log = '';
    const p = spawn(cmd, args, { env: { ...process.env, SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy', ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } };
    const timer = setTimeout(() => { log += '\n(no picture after 180 s)'; stop(); }, 180000);
    const read = (d) => { log += d; if (/frame \d+ -> /.test(log) && existsSync(shot)) setTimeout(stop, 200); };
    p.stdout.on('data', read); p.stderr.on('data', read);
    p.on('exit', (code) => {
      clearTimeout(timer);
      writeLog(label, log);
      if (!existsSync(shot)) return done({ error: `no picture (exit ${code}): ${log.trim().split('\n').slice(-3).join(' | ')}` });
      try { done({ p: look(shot) }); } catch (e) { done({ error: e.message }); }
    });
  });
}
const writeLog = (label, text) => writeFileSync(join(work, `${label}.log`), text);
const good = (p) => p.colours >= 100 && p.lit >= 0.5;
const runArgs = (shot) => ['--fixed-step', '16.6667', '--shot', String(FRAME), shot];

const files = existsSync(dir) ? readdirSync(dir) : [];
const tgz = files.find((f) => f.endsWith(`-linux-${arch}.tar.gz`)), img = files.find((f) => f.endsWith(`-linux-${arch}.AppImage`));
say(!!tgz && !!img, `the Linux ${arch} packages in ${dir}: ${tgz || 'no .tar.gz'}, ${img || 'no .AppImage'}`);
if (tgz && img) {
  const un = join(work, 'tar');
  mkdirSync(un, { recursive: true });
  const t = spawnSync('tar', ['-xzf', join(dir, tgz), '-C', un]);
  if (t.status !== 0) say(false, `unpacking ${tgz}`);
  const top = join(un, tgz.replace(/\.tar\.gz$/, ''));
  const app = /^\s*app\s*=\s*(\S+)/m.exec(project)?.[1];
  for (const gpu of gpus) {
    const env = gpu === 'gl' ? { WASMCART_NO_WGPU: '1' } : {};
    const data = join(work, `data-${gpu}`);
    chmodSync(join(dir, img), 0o755);
    const a = await launch(join(dir, img), runArgs(join(work, `appimage-${gpu}.ppm`)), { ...env, APPIMAGE_EXTRACT_AND_RUN: '1', XDG_DATA_HOME: data }, join(work, `appimage-${gpu}.ppm`), `appimage-${gpu}`);
    const link = join(data, appId || '', `${app}.wasc`);
    const linked = existsSync(link) && lstatSync(link).isSymbolicLink();
    say(!a.error && good(a.p) && linked, `${img} on ${gpu}: ${a.error || `frame ${FRAME}, ${a.p.colours} colours, ${(a.p.lit * 100).toFixed(0)}% lit`}; the cart runs from ${link}${linked ? '' : ' (NOT there: saves would go nowhere)'}`);
    const b = await launch(join(top, app), runArgs(join(work, `tar-${gpu}.ppm`)), env, join(work, `tar-${gpu}.ppm`), `tar-${gpu}`);
    say(!b.error && good(b.p), `${tgz}'s launcher on ${gpu}: ${b.error || `frame ${FRAME}, ${b.p.colours} colours, ${(b.p.lit * 100).toFixed(0)}% lit`}`);
  }
  // the control: the same launcher with its cart cut short must not pass
  const cart = join(top, `${app}.wasc`);
  truncateSync(cart, Math.floor(statSync(cart).size / 2));
  const c = await launch(join(top, app), runArgs(join(work, 'control.ppm')), {}, join(work, 'control.ppm'), 'control');
  say(!!c.error || !good(c.p), `control (the cart cut in half): ${c.error ? `no picture, as it must: ${c.error.slice(0, 160)}` : `a picture of ${c.p.colours} colours: this check cannot tell`}`);
}
console.log(failed ? `${failed} launch check(s) failed` : 'every launch check passed');
process.exit(failed ? 1 : 0);
