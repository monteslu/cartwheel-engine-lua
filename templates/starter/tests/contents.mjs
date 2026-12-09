#!/usr/bin/env node
// What is in each release package, checked without running it: every package carries the very cart attached as
// <app>-<version>.wasc (byte for byte), the player beside it and a launcher; the macOS .app is laid out as macOS
// expects (and, on a Mac, its signature verifies); the APK is this game's (its id, name and version), signed, with the
// player's libraries. Control, which must fail: the same checks held to a cart with one byte changed.
//
//   node tests/contents.mjs <out/release dir> [--only <target>[,...]]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { toolsDir } from '../scripts/cwl.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const dir = resolve(argv.find((a, i) => !a.startsWith('-') && argv[i - 1] !== '--only') || join(ROOT, 'out', 'release'));
const only = (() => { const i = argv.indexOf('--only'); return i < 0 ? null : argv[i + 1].split(','); })();
const { readZip } = await import(pathToFileURL(join(await toolsDir(), 'tools', 'lib', 'archive.mjs')).href);
const project = readFileSync(join(ROOT, 'project.cwproj'), 'utf8');
const get = (k) => new RegExp(`^\\s*${k}\\s*=\\s*"?([^"\\n]*?)"?\\s*$`, 'm').exec(project)?.[1];
const app = get('app'), appId = get('app_id'), title = get('title') || get('name') || app;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const files = existsSync(dir) ? readdirSync(dir) : [];
const wascName = files.find((f) => f.endsWith('.wasc'));
if (!wascName) { console.log(`FAIL no .wasc in ${dir}`); process.exit(1); }
const version = wascName.slice(app.length + 1, -'.wasc'.length);
const want = sha(readFileSync(join(dir, wascName)));

/** a .tar.gz's members: name -> { data, mode } */
function untarList(buf) {
  const b = gunzipSync(buf), out = new Map();
  for (let p = 0; p + 512 <= b.length;) {
    const h = b.subarray(p, p + 512);
    if (h.every((x) => x === 0)) break;
    const str = (o, n) => h.toString('utf8', o, o + n).replace(/\0.*$/s, '');
    const name = (str(345, 155) ? str(345, 155) + '/' : '') + str(0, 100), size = parseInt(str(124, 12), 8) || 0;
    out.set(name, { data: b.subarray(p + 512, p + 512 + size), mode: parseInt(str(100, 8), 8) });
    p += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

/** each package's problems, given the cart hash it must carry */
function problems(cartSha) {
  const res = [];
  const check = (name, list) => res.push({ name, wrong: list.filter(Boolean) });
  const has = (m, n) => m.has(n) ? null : `no ${n}`;
  for (const a of ['x64', 'arm64']) {
    const t = `${app}-${version}-linux-${a}`;
    if (only && !only.includes(`linux-${a}`)) continue;
    if (!files.includes(`${t}.tar.gz`)) { check(`${t}.tar.gz`, ['missing']); continue; }
    const m = untarList(readFileSync(join(dir, `${t}.tar.gz`)));
    const cart = m.get(`${t}/${app}.wasc`);
    check(`${t}.tar.gz`, [has(m, `${t}/wasmcart-run`), has(m, `${t}/wgpu/dawn.node`), has(m, `${t}/${app}`),
      m.get(`${t}/${app}`) && !(m.get(`${t}/${app}`).mode & 0o111) ? 'the launcher is not a program' : null,
      m.get(`${t}/wasmcart-run`) && !(m.get(`${t}/wasmcart-run`).mode & 0o111) ? 'the player is not a program' : null,
      !cart ? 'no cart' : sha(cart.data) !== cartSha ? 'its cart is not the released .wasc' : null]);
    const img = `${t}.AppImage`;
    if (!files.includes(img)) { check(img, ['missing']); continue; }
    const ib = readFileSync(join(dir, img));
    const sq = ib.indexOf(Buffer.from('hsqs'), 4096);
    check(img, [ib.subarray(1, 4).toString() !== 'ELF' ? 'not an ELF runtime' : null, sq < 0 ? 'no squashfs after the runtime' : null]);
  }
  for (const a of ['arm64', 'x64']) {
    const t = `${app}-${version}-macos-${a}`;
    if (only && !only.includes(`macos-${a}`)) continue;
    if (!files.includes(`${t}.zip`)) { check(`${t}.zip`, ['missing']); continue; }
    const z = readZip(join(dir, `${t}.zip`)), names = new Set(z.entries.map((e) => e.name));
    const bundle = `${t}/${title.replace(/[/:\\]/g, '-')}.app/Contents`;
    const cart = z.get(`${bundle}/Resources/${app}.wasc`);
    const plist = z.get(`${bundle}/Info.plist`)?.data().toString('utf8') || '';
    check(`${t}.zip`, [has(names, `${bundle}/MacOS/${app}`), has(names, `${bundle}/Resources/player/wasmcart-run`),
      has(names, `${bundle}/Resources/player/libGLESv2.dylib`), has(names, `${bundle}/Resources/player/wgpu/dawn.node`),
      plist.includes(`<string>${appId}</string>`) ? null : `Info.plist does not name ${appId}`,
      plist.includes(`<string>${version}</string>`) ? null : `Info.plist does not say ${version}`,
      !cart ? 'no cart' : sha(cart.data()) !== cartSha ? 'its cart is not the released .wasc' : null,
      ...(process.platform === 'darwin' ? [macSignature(join(dir, `${t}.zip`), bundle)] : [])]);
  }
  if (!only || only.includes('windows-x64')) {
    const t = `${app}-${version}-windows-x64`;
    if (!files.includes(`${t}.zip`)) check(`${t}.zip`, ['missing']);
    else {
      const z = readZip(join(dir, `${t}.zip`)), names = new Set(z.entries.map((e) => e.name)), cart = z.get(`${t}/${app}.wasc`);
      check(`${t}.zip`, [has(names, `${t}/wasmcart-run.exe`), has(names, `${t}/SDL2.dll`), has(names, `${t}/libGLESv2.dll`),
        has(names, `${t}/wgpu/dawn.node`), has(names, `${t}/${app}.bat`),
        !cart ? 'no cart' : sha(cart.data()) !== cartSha ? 'its cart is not the released .wasc' : null]);
    }
  }
  if (!only || only.includes('android-arm64')) {
    const apk = files.find((f) => f.startsWith(`${app}-${version}-android-arm64`) && f.endsWith('.apk'));
    if (!apk) check(`${app}-${version}-android-arm64-debug.apk`, ['missing']);
    else {
      const z = readZip(join(dir, apk)), cart = z.get('assets/cart.wasc');
      const w = [has(new Set(z.entries.map((e) => e.name)), 'lib/arm64-v8a/libmain.so'), has(new Set(z.entries.map((e) => e.name)), 'classes.dex'),
        !cart ? 'no cart' : sha(cart.data()) !== cartSha ? 'its cart is not the released .wasc' : null];
      const bt = buildTools();
      if (bt) {
        const badge = spawnSync(join(bt, 'aapt2'), ['dump', 'badging', join(dir, apk)], { encoding: 'utf8' }).stdout || '';
        if (!badge.includes(`package: name='${appId}'`)) w.push(`its package is not ${appId}`);
        if (!badge.includes(`versionName='${version}'`)) w.push(`its version is not ${version}`);
        if (!badge.includes(`application-label:'${title}'`)) w.push(`its name is not ${title}`);
        if (spawnSync(join(bt, 'apksigner'), ['verify', join(dir, apk)], { encoding: 'utf8' }).status !== 0) w.push('apksigner does not verify it');
      } else w.push('no Android build tools here to read it (ANDROID_HOME)');
      check(apk, w);
    }
  }
  return res;
}
function buildTools() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'Android', 'Sdk');
  if (!existsSync(join(sdk, 'build-tools'))) return null;
  const v = readdirSync(join(sdk, 'build-tools')).filter((d) => existsSync(join(sdk, 'build-tools', d, 'aapt2'))).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
  return v ? join(sdk, 'build-tools', v) : null;
}
/** the zip unpacked as a person would (ditto keeps the signature's extended attributes), then codesign's verdict */
function macSignature(zip, bundle) {
  const to = join(ROOT, 'out', 'contents-mac');
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  if (spawnSync('ditto', ['-x', '-k', zip, to]).status !== 0) return 'ditto cannot unpack it';
  const r = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', join(to, dirname(bundle))], { encoding: 'utf8' });
  rmSync(to, { recursive: true, force: true });
  return r.status === 0 ? null : `its signature does not verify: ${(r.stderr || '').trim().split('\n').pop()}`;
}

let failed = 0;
for (const p of problems(want)) {
  if (p.wrong.length) failed++;
  console.log(`${p.wrong.length ? 'FAIL' : 'ok  '} ${p.name}${p.wrong.length ? ': ' + p.wrong.join('; ') : ''}`);
}
// the control: held to another cart, every package that carries one must fail
const changed = sha(Buffer.concat([readFileSync(join(dir, wascName)), Buffer.from([0])]));
const ctl = problems(changed).filter((p) => !p.name.endsWith('.AppImage'));
const passed = ctl.filter((p) => !p.wrong.some((w) => /released \.wasc/.test(w)));
console.log(`${passed.length ? 'FAIL' : 'ok  '} control (a cart with a byte added): ${passed.length ? `${passed.map((p) => p.name).join(', ')} passed anyway` : `each of the ${ctl.length} packages fails, as it must`}`);
if (passed.length) failed++;
console.log(failed ? `${failed} package check(s) failed` : `every package of ${app} ${version} checked`);
process.exit(failed ? 1 : 0);
