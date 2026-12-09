#!/usr/bin/env node
// A packed game as native programs: the cart with wasmcart-native's released player beside it (Linux, macOS,
// Windows), or inside wasmcart-android's prebuilt player (Android). The game runs as it does everywhere else (the same
// cart, the same Lua with its JIT on V8), in a window, with no browser. Plain Node and nothing compiled: every desktop
// target can be made on any machine; the Android APK needs the Android SDK's build tools and a JDK.
//
//   node tools/export-native.mjs <game.wasc | game dir> [--target <target>[,<target>...] | --target all]
//                                [-o <dir>] [--name <id>] [--zip]
//   node tools/export-native.mjs <game.wasc | game dir> --release [--target ...|all] [-o <dir>] [--version <v>]
//
//   <game.wasc | game dir>   a cart tools/pack.mjs made, or a game's directory (it is packed --release first)
//   --target                 linux-x86_64 (the default on this machine: its own), linux-aarch64, macos-aarch64,
//                            macos-x86_64, windows-x86_64 (the targets wasmcart-native releases a player for), and
//                            android-arm64. The release names are taken too: linux-x64, linux-arm64, macos-arm64,
//                            macos-x64, windows-x64. With --release, `wasc` is a target as well (the cart itself),
//                            and `all` (the default with --release) is every one of them; without it, `all` is the
//                            five desktop targets, as it always was
//   -o <dir>                 where the exports go (default: export/ beside the cart, release/ with --release)
//   --name <id>              the file and launcher name (default: the cart's name, `app` in project.cwproj)
//   --zip                    also <dir>/<name>-<target>.zip of each folder (programs keep their mode in it)
//   --json                   one line of JSON on stdout for each target: { target, files: [...], ... }
//
// --release writes what a game's GitHub release attaches, named as the C starter names them (<app> the cart's name,
// <v> --version, else the cart's version):
//   <app>-<v>-linux-x64.tar.gz, <app>-<v>-linux-x64.AppImage     (and linux-arm64)
//   <app>-<v>-windows-x64.zip
//   <app>-<v>-macos-arm64.zip, <app>-<v>-macos-x64.zip          (an .app; signed ad hoc when made on a Mac)
//   <app>-<v>-android-arm64-debug.apk                            (-android-arm64.apk with --keystore)
//   <app>-<v>.wasc                                               (the cart: any wasmcart host)
// Options of a release:
//   --version <v>            the version in the file names and inside the packages (default: the cart's)
//   --project <dir>          the game's directory, for app_id and the title (a game dir given as the input is used)
//   --app-id <id>            the application id (default: app_id in project.cwproj, else org.cartwheel.<name>)
//   --title <text>           what people read (default: title, else name, in project.cwproj; else the cart's)
//   --no-appimage            Linux: the .tar.gz alone (an AppImage needs mksquashfs: squashfs-tools)
//   --sign auto|required|none   macOS: ad hoc signing with codesign, which exists only on a Mac. auto (default):
//                            signed on a Mac, unsigned elsewhere (said so); required: fail where it cannot sign.
//                            CODESIGN_IDENTITY names an identity in place of ad hoc
//   --android-kit <dir|zip>  the Android player kit (default: build/android/kit in a checkout, else this release's)
//   --keystore <file> --keystore-alias <alias>   sign the APK for a store (passwords in CWL_ANDROID_STORE_PASSWORD
//                            and CWL_ANDROID_KEY_PASSWORD); without them it is signed with a debug key
//
// A desktop export is a directory: wasmcart-run (the player; wasmcart-run.exe on Windows), its wgpu/ directory (WebGPU:
// Vulkan on Linux, Metal on macOS, D3D12 on Windows) and the libraries it came with, <name>.wasc, a launcher (<name> on
// Linux, <name>.command on macOS, <name>.bat on Windows) and README.txt. The player is downloaded once from
// wasmcart-native's release (scripts/deps.lock pins it and its SHA-256) into the tools' cache.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip, writeTarGz, writeZip } from './lib/archive.mjs';
import { readProject } from './lib/project.mjs';
import { cacheDir, findAndroidKit, findNativePlayer, nativeTarget, nativeTargets, pinnedFile, release } from './lib/release.mjs';
import { pack } from './pack.mjs';

/** release names (the C starter's) of wasmcart-native's targets, and back */
const RELEASE_NAME = { 'linux-x86_64': 'linux-x64', 'linux-aarch64': 'linux-arm64', 'macos-aarch64': 'macos-arm64', 'macos-x86_64': 'macos-x64', 'windows-x86_64': 'windows-x64' };
const NATIVE_NAME = Object.fromEntries(Object.entries(RELEASE_NAME).map(([k, v]) => [v, k]));

/** every target name this tool takes, canonical (wasmcart-native's names, android-arm64, wasc) */
export function allTargets({ release: rel = false } = {}) {
  return [...nativeTargets(), 'android-arm64', ...(rel ? ['wasc'] : [])];
}
/** a target as given (either naming) to its canonical name, or an error naming the ones there are */
export function canonicalTarget(t, { release: rel = false } = {}) {
  const c = NATIVE_NAME[t] || t;
  if (!allTargets({ release: rel }).includes(c)) {
    throw new Error(`no target ${t}: ${allTargets({ release: rel }).map((x) => RELEASE_NAME[x] ? `${x} (${RELEASE_NAME[x]})` : x).join(', ')}`);
  }
  return c;
}

const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** files under dir, sorted, as { rel, full, mode } */
function walk(dir, base = '', out = []) {
  for (const n of readdirSync(dir).sort()) {
    const full = join(dir, n), rel = base ? `${base}/${n}` : n, st = statSync(full);
    if (st.isDirectory()) walk(full, rel, out);
    else if (st.isFile()) out.push({ rel, full, mode: st.mode & 0o777 });
  }
  return out;
}
/** a program in a package (its mode bit is lost when the package is made on Windows, so its name counts too) */
const isProgram = (f) => (f.mode & 0o111) !== 0 || /(^|\/)(wasmcart-run|AppRun)$|\.command$/.test(f.rel);

/** a PNG's size, or null */
function pngSize(b) {
  if (!b || b.length < 24 || b.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
/** an .icns holding one PNG, typed by its size */
function icns(png) {
  const s = pngSize(png);
  const type = { 16: 'icp4', 32: 'icp5', 64: 'icp6', 128: 'ic07', 256: 'ic08', 512: 'ic09', 1024: 'ic10' }[s && s.w === s.h ? s.w : 0] || 'ic10';
  const entry = Buffer.alloc(8);
  entry.write(type, 0, 'ascii');
  entry.writeUInt32BE(8 + png.length, 4);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(16 + png.length, 4);
  return Buffer.concat([head, entry, png]);
}

/** "1.2.3" -> 10203 (Android's integer version, as the engine's export counts it) */
export function versionCode(v) {
  const p = String(v).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  return (p[0] || 0) * 10000 + (p[1] || 0) * 100 + (p[2] || 0) || 1;
}

/** what the packages say about the game: from the cart, the project (if any) and the options */
function gameInfo(cart, o) {
  const z = readZip(cart);
  const manifest = JSON.parse(z.get('manifest.json')?.data().toString('utf8') || 'null');
  if (!manifest || !z.get('cart.wasm')) throw new Error(`${o.cart} is not a cart`);
  const project = o.project ? readProject(resolve(o.project)) : null;
  const name = o.name || manifest.name;
  const title = o.title || project?.title || project?.get('name') || manifest.title || name;
  const version = o.version || manifest.version || project?.version || '0.1.0';
  const appId = o.appId || project?.get('app_id') || `org.cartwheel.${name.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`;
  if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(appId)) throw new Error(`app_id "${appId}" is not an application id (e.g. org.example.mygame)`);
  const iconPath = manifest.art?.icon;
  const icon = iconPath && z.get(iconPath) ? z.get(iconPath).data() : null;
  return { manifest, name, title, version, appId, icon: pngSize(icon) ? icon : null, description: manifest.description || project?.description || '' };
}

function launcherText(kind, { title, exe, cart, appId }) {
  if (kind === 'bat') return `@echo off\r\nrem ${title}: the game's cart in the player beside it\r\nstart "" "%~dp0${exe}" "%~dp0${cart}" %*\r\n`;
  return `#!/bin/sh\n# ${title}: the game's cart in the player beside it\nhere="$(cd "$(dirname "$0")" && pwd)"\nexec "$here/${exe}" "$here/${cart}" "$@"\n`;
}

function readme({ title, version, rel, playerVersion, target, launcher, name }) {
  const windows = target.startsWith('windows'), mac = target.startsWith('macos');
  return [
    `${title}${version ? ' ' + version : ''}`,
    '',
    `Start it with ${launcher}${windows ? '' : mac ? ' (double-click, or run it in a terminal)' : ' (./' + launcher + ')'}.`,
    `Options go through to the player: ${windows ? launcher : './' + launcher} --fullscreen, --res 1920x1080, --fps.`,
    '',
    'What is here:',
    `  ${name}.wasc: the game, a cartwheel cart (cartwheel-engine-lua ${rel.version}, engine ${rel.engine})`,
    `  wasmcart-run${windows ? '.exe' : ''}: the player, wasmcart-native ${playerVersion} (https://github.com/wasmcart/wasmcart-native)`,
    '  wgpu/: what the player draws WebGPU carts with; keep it beside the player',
    ...(mac ? ['', 'macOS: the player is not signed with a Developer ID. The first time, open it from the context menu (Open), or clear',
      'the download mark with: xattr -dr com.apple.quarantine <this folder>'] : []),
    ...(target.startsWith('linux') ? ['', 'Linux: the player needs the system\'s SDL2 dependencies (X11 or Wayland, ALSA or PulseAudio) and a GPU with',
      'Vulkan (WebGPU) or OpenGL ES 3.0, as any desktop has.'] : []),
    ...(windows ? ['', 'Windows 10 or later. The player opens a console window beside the game\'s; closing either ends the game.'] : []),
    '',
  ].join(windows ? '\r\n' : '\n');
}

/** the player and the cart in a folder (the export without --release, and the start of every desktop package) */
async function desktopFolder(target, cart, dir, info, say) {
  const player = await findNativePlayer(target, { say });
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(player.dir, dir, { recursive: true, filter: (src) => basename(src) !== '.sha256' });
  copyFileSync(cart, join(dir, `${info.name}.wasc`));
  const windows = target.startsWith('windows'), mac = target.startsWith('macos');
  const launcher = windows ? `${info.name}.bat` : mac ? `${info.name}.command` : info.name;
  writeFileSync(join(dir, launcher), launcherText(windows ? 'bat' : 'sh', { title: info.title, exe: player.exe, cart: `${info.name}.wasc` }));
  try { chmodSync(join(dir, launcher), 0o755); chmodSync(join(dir, player.exe), 0o755); } catch { /* a file system without modes */ }
  writeFileSync(join(dir, 'README.txt'), readme({ ...info, rel: release(), playerVersion: player.version, target, launcher }));
  return { player, launcher };
}

function zipFolder(dir, top, out, extra = {}) {
  writeZip(out, walk(dir).map((f) => ({
    name: `${top}/${f.rel}`, data: readFileSync(f.full), store: /\.(wasc|apk)$/.test(f.rel),
    mode: isProgram(f) || /\.command$/.test(f.rel) || extra.programs?.includes(f.rel) ? 0o755 : 0o644,
  })));
  return out;
}

function have(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { stdio: 'ignore' });
  return !r.error;
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' && /\.(bat|cmd)$/i.test(cmd), ...opts });
  if (r.error) throw new Error(`${basename(cmd)}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${basename(cmd)} ${args[0] || ''} failed (exit ${r.status}): ${(r.stderr || r.stdout || '').trim().split('\n').slice(-6).join(' | ')}`);
  return r.stdout;
}

// ---------------------------------------------------------------------------------------------------- Linux
async function linuxRelease(target, cart, outDir, work, info, o, say) {
  const plat = RELEASE_NAME[target], top = `${info.name}-${info.version}-${plat}`;
  const stage = join(work, top);
  const { player, launcher } = await desktopFolder(target, cart, stage, info, say);
  if (info.icon) writeFileSync(join(stage, `${info.name}.png`), info.icon);
  writeFileSync(join(stage, `${info.name}.desktop`), desktop(info, `./${launcher}`));
  const files = [];
  const tgz = join(outDir, `${top}.tar.gz`);
  writeTarGz(tgz, walk(stage).map((f) => ({ name: `${top}/${f.rel}`, data: readFileSync(f.full), mode: isProgram(f) || f.rel === launcher ? 0o755 : 0o644 })));
  files.push(tgz);
  if (o.appimage !== false) {
    if (!have('mksquashfs', ['-version'])) throw new Error('an AppImage needs mksquashfs (Debian and Ubuntu: apt install squashfs-tools; or pass --no-appimage)');
    const arch = target.endsWith('aarch64') ? 'aarch64' : 'x86_64';
    const runtime = await pinnedFile(`appimage-runtime:${arch}`, { say });
    const appdir = join(work, `${top}.AppDir`), lib = join(appdir, 'usr', 'lib', info.name);
    rmSync(appdir, { recursive: true, force: true });
    mkdirSync(lib, { recursive: true });
    cpSync(player.dir, lib, { recursive: true, filter: (src) => basename(src) !== '.sha256' });
    chmodSync(join(lib, player.exe), 0o755);
    copyFileSync(cart, join(lib, `${info.name}.wasc`));
    // The AppImage is read-only and the player saves beside the cart: it is run through a link in the user's data
    // directory, so the save (<cart>.sav) is written there and kept between runs
    writeFileSync(join(appdir, 'AppRun'), `#!/bin/sh
# ${info.title}: the game's cart in the player, run through a link in the user's data directory (saves land there)
here="$(dirname "$(readlink -f "$0")")"
cart="$here/usr/lib/${info.name}/${info.name}.wasc"
data="\${XDG_DATA_HOME:-$HOME/.local/share}/${info.appId}"
if mkdir -p "$data" 2>/dev/null && ln -sf "$cart" "$data/${info.name}.wasc" 2>/dev/null; then cart="$data/${info.name}.wasc"; fi
exec "$here/usr/lib/${info.name}/${player.exe}" "$cart" "$@"
`);
    chmodSync(join(appdir, 'AppRun'), 0o755);
    writeFileSync(join(appdir, `${info.name}.desktop`), desktop(info, info.name));
    if (info.icon) {
      writeFileSync(join(appdir, `${info.name}.png`), info.icon);
      mkdirSync(join(appdir, 'usr/share/icons/hicolor/256x256/apps'), { recursive: true });
      writeFileSync(join(appdir, 'usr/share/icons/hicolor/256x256/apps', `${info.name}.png`), info.icon);
    }
    const sq = join(work, `${top}.squashfs`);
    run('mksquashfs', [appdir, sq, '-root-owned', '-noappend', '-no-progress', '-quiet', '-comp', 'gzip', '-all-time', '315619200', '-mkfs-time', '315619200', '-no-xattrs']);
    const img = join(outDir, `${top}.AppImage`);
    writeFileSync(img, Buffer.concat([readFileSync(runtime), readFileSync(sq)]));
    chmodSync(img, 0o755);
    rmSync(appdir, { recursive: true, force: true });
    rmSync(sq, { force: true });
    files.push(img);
  }
  return { files };
}
function desktop(info, exec) {
  return `[Desktop Entry]\nType=Application\nName=${info.title}\nExec=${exec}\n${info.icon ? `Icon=${info.name}\n` : ''}Categories=Game;\nTerminal=false\n`;
}

// ---------------------------------------------------------------------------------------------------- Windows
async function windowsRelease(target, cart, outDir, work, info, o, say) {
  const top = `${info.name}-${info.version}-${RELEASE_NAME[target]}`, stage = join(work, top);
  await desktopFolder(target, cart, stage, info, say);
  return { files: [zipFolder(stage, top, join(outDir, `${top}.zip`))] };
}

// ---------------------------------------------------------------------------------------------------- macOS
// <Title>.app/Contents: Info.plist; MacOS/<name>, the launcher; Resources/player/ (wasmcart-run, its libraries and
// wgpu/, as wasmcart-native ships them: the player finds each beside itself), Resources/<name>.wasc and the icon.
// The bundle is read-only once signed and the player saves beside the cart, so the launcher runs the cart through a
// link in ~/Library/Application Support/<app id>/ and the save is written there.
async function macRelease(target, cart, outDir, work, info, o, say) {
  const top = `${info.name}-${info.version}-${RELEASE_NAME[target]}`, stage = join(work, top);
  const player = await findNativePlayer(target, { say });
  rmSync(stage, { recursive: true, force: true });
  const app = join(stage, `${info.title.replace(/[/:\\]/g, '-')}.app`), C = join(app, 'Contents');
  const pdir = join(C, 'Resources', 'player');
  mkdirSync(join(C, 'MacOS'), { recursive: true });
  cpSync(player.dir, pdir, { recursive: true, filter: (src) => basename(src) !== '.sha256' });
  chmodSync(join(pdir, player.exe), 0o755);
  copyFileSync(cart, join(C, 'Resources', `${info.name}.wasc`));
  writeFileSync(join(C, 'MacOS', info.name), `#!/bin/sh
# ${info.title}: the game's cart in the player inside this bundle, run through a link in Application Support (saves land there)
res="$(cd "$(dirname "$0")/../Resources" && pwd)"
cart="$res/${info.name}.wasc"
data="$HOME/Library/Application Support/${info.appId}"
if mkdir -p "$data" 2>/dev/null && ln -sf "$cart" "$data/${info.name}.wasc" 2>/dev/null; then cart="$data/${info.name}.wasc"; fi
exec "$res/player/${player.exe}" "$cart" "$@"
`);
  chmodSync(join(C, 'MacOS', info.name), 0o755);
  if (info.icon) writeFileSync(join(C, 'Resources', `${info.name}.icns`), icns(info.icon));
  writeFileSync(join(C, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${xml(info.title)}</string>
  <key>CFBundleDisplayName</key><string>${xml(info.title)}</string>
  <key>CFBundleIdentifier</key><string>${xml(info.appId)}</string>
  <key>CFBundleExecutable</key><string>${xml(info.name)}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${xml(info.version)}</string>
  <key>CFBundleVersion</key><string>${xml(info.version)}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>${info.icon ? `
  <key>CFBundleIconFile</key><string>${xml(info.name)}</string>` : ''}
  <key>NSHighResolutionCapable</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.games</string>
</dict>
</plist>
`);
  writeFileSync(join(stage, 'README.txt'), `${info.title} ${info.version} for macOS 11 or later on ${target.endsWith('aarch64') ? 'Apple silicon (arm64)' : 'Intel (x86_64)'}.

Open ${basename(app)}. It runs the game's cart (cartwheel-engine-lua ${release().version}) in wasmcart-native
${player.version}: WebGPU on Metal, or OpenGL ES 3.0 through ANGLE when WebGPU does not start.

This build is signed ad hoc, not with a Developer ID, and not notarized: the first time, macOS refuses to open it.
Right-click the app, choose Open, then Open again (or System Settings > Privacy & Security > Open Anyway). From a
terminal: xattr -dr com.apple.quarantine "${basename(app)}".
`);
  // ad hoc signatures, inside out: every Mach-O file the player brings, then the bundle
  const mode = o.sign || 'auto';
  const canSign = process.platform === 'darwin' && existsSync('/usr/bin/codesign');
  let signed = false;
  if (mode !== 'none' && canSign) {
    const id = process.env.CODESIGN_IDENTITY || '-';
    for (const f of walk(pdir)) {
      const head = readFileSync(f.full).subarray(0, 4).readUInt32BE(0);
      if ([0xcffaedfe, 0xcefaedfe, 0xcafebabe, 0xfeedfacf].includes(head)) run('codesign', ['--force', '--sign', id, f.full]);
    }
    run('codesign', ['--force', '--sign', id, app]);
    run('codesign', ['--verify', '--deep', '--strict', app]);
    signed = true;
  } else if (mode === 'required') {
    throw new Error('--sign required: codesign exists only on a Mac (run this export there)');
  } else if (mode !== 'none') say(`${target}: not signed (codesign exists only on a Mac); a Mac then refuses it until it is signed`);
  const zip = join(outDir, `${top}.zip`);
  rmSync(zip, { force: true });
  if (signed) run('ditto', ['-c', '-k', '--keepParent', stage, zip]); // keeps the signature of the launcher (an extended attribute)
  else zipFolder(stage, top, zip, { programs: [relative(stage, join(C, 'MacOS', info.name)).split('\\').join('/')] });
  return { files: [zip], signed };
}

// ---------------------------------------------------------------------------------------------------- Android
function androidSdk() {
  const c = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), 'Android', 'Sdk'), join(homedir(), 'Library', 'Android', 'sdk'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk')].filter(Boolean);
  const sdk = c.find((d) => existsSync(join(d, 'build-tools')));
  if (!sdk) throw new Error('the APK needs the Android SDK\'s build tools: set ANDROID_HOME (sdkmanager "build-tools;36.0.0" "platforms;android-36")');
  return sdk;
}
const vnum = (v) => v.split(/[.-]/).map((x) => parseInt(x, 10) || 0).reduce((a, x) => a * 1000 + x, 0);

async function androidApk(cart, outFile, work, info, o, say) {
  const kit = await findAndroidKit({ given: o.androidKit, say });
  const meta = JSON.parse(readFileSync(join(kit, 'kit.json'), 'utf8'));
  const sdk = androidSdk(), win = process.platform === 'win32';
  const bt = readdirSync(join(sdk, 'build-tools')).filter((v) => existsSync(join(sdk, 'build-tools', v, win ? 'aapt2.exe' : 'aapt2')))
    .sort((a, b) => vnum(b) - vnum(a))[0];
  if (!bt) throw new Error(`no build tools with aapt2 in ${sdk}/build-tools (sdkmanager "build-tools;36.0.0")`);
  const tool = (n) => join(sdk, 'build-tools', bt, win ? (n === 'apksigner' ? 'apksigner.bat' : `${n}.exe`) : n);
  const plat = readdirSync(join(sdk, 'platforms')).filter((p) => /^android-\d+$/.test(p) && +p.slice(8) >= meta.target_sdk && existsSync(join(sdk, 'platforms', p, 'android.jar')))
    .sort((a, b) => +b.slice(8) - +a.slice(8))[0];
  if (!plat) throw new Error(`the APK needs platforms;android-${meta.target_sdk} in ${sdk} (sdkmanager "platforms;android-${meta.target_sdk}")`);
  if (!have('java', ['-version'])) throw new Error('the APK is signed with apksigner, which needs Java (a JDK 17 or later)');
  const w = join(work, 'android');
  rmSync(w, { recursive: true, force: true });
  mkdirSync(w, { recursive: true });
  // resources: the game's name, and its icon (else the kit's adaptive icon)
  const res = join(w, 'res');
  cpSync(join(kit, 'res'), res, { recursive: true });
  mkdirSync(join(res, 'values'), { recursive: true });
  writeFileSync(join(res, 'values', 'strings.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="app_name">${xml(info.title).replace(/'/g, "\\'")}</string>\n</resources>\n`);
  writeFileSync(join(res, 'values', 'colors.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#1E2430</color>\n</resources>\n');
  if (info.icon) {
    rmSync(join(res, 'mipmap-anydpi-v26'), { recursive: true, force: true });
    for (const d of readdirSync(res).filter((d) => d.startsWith('mipmap-'))) rmSync(join(res, d), { recursive: true, force: true });
    mkdirSync(join(res, 'mipmap-xxxhdpi'), { recursive: true });
    writeFileSync(join(res, 'mipmap-xxxhdpi', 'ic_launcher.png'), info.icon);
  }
  // the manifest: this game's id and version; a game is not a player, so it does not offer to open other carts
  let m = readFileSync(join(kit, 'AndroidManifest.xml'), 'utf8')
    .replace(/package="[^"]*"/, `package="${info.appId}"`)
    .replace(/android:versionCode="[^"]*"/, `android:versionCode="${versionCode(info.version)}"`)
    .replace(/android:versionName="[^"]*"/, `android:versionName="${xml(info.version)}"`)
    .replace(/(<!--[^>]*-->\s*)?<intent-filter>(?:(?!<\/intent-filter>)[\s\S])*android\.intent\.action\.VIEW[\s\S]*?<\/intent-filter>\s*/g, '');
  if (!m.includes(`package="${info.appId}"`) || m.includes('action.VIEW')) throw new Error(`the kit's AndroidManifest.xml is not the one this tool knows how to set`);
  writeFileSync(join(w, 'AndroidManifest.xml'), m);
  run(tool('aapt2'), ['compile', '--dir', res, '-o', join(w, 'res.zip')]);
  run(tool('aapt2'), ['link', '-o', join(w, 'base.apk'), '-I', join(sdk, 'platforms', plat, 'android.jar'), '--manifest', join(w, 'AndroidManifest.xml'), join(w, 'res.zip')]);
  // the APK: aapt2's manifest and resources as it wrote them, the kit's code and libraries (stored, so they load in
  // place: extractNativeLibs is false), the cart (stored) and the licenses
  const base = readZip(join(w, 'base.apk'));
  const entries = base.entries.map((e) => ({ name: e.name, raw: e.raw(), method: e.method, crc: e.crc, size: e.size }));
  for (const f of walk(kit)) {
    if (/^classes\d*\.dex$/.test(f.rel)) entries.push({ name: f.rel, data: readFileSync(f.full) });
    else if (f.rel.startsWith('lib/')) entries.push({ name: f.rel, data: readFileSync(f.full), store: true });
    else if (f.rel.startsWith('licenses/')) entries.push({ name: `assets/${f.rel}`, data: readFileSync(f.full) });
  }
  entries.push({ name: 'assets/cart.wasc', data: readFileSync(cart), store: true });
  writeZip(join(w, 'unaligned.apk'), entries);
  // 16 KB pages for the libraries (Android 15 and later), 4 bytes for the rest
  const pageArgs = vnum(bt) >= vnum('35.0.0') ? ['-P', '16'] : ['-p'];
  run(tool('zipalign'), ['-f', ...pageArgs, '4', join(w, 'unaligned.apk'), join(w, 'aligned.apk')]);
  let sign;
  if (o.keystore) {
    if (!o.keystoreAlias) throw new Error('--keystore needs --keystore-alias');
    if (!process.env.CWL_ANDROID_STORE_PASSWORD) throw new Error('--keystore: the password goes in CWL_ANDROID_STORE_PASSWORD (and CWL_ANDROID_KEY_PASSWORD)');
    sign = ['--ks', resolve(o.keystore), '--ks-key-alias', o.keystoreAlias, '--ks-pass', 'env:CWL_ANDROID_STORE_PASSWORD',
      '--key-pass', process.env.CWL_ANDROID_KEY_PASSWORD ? 'env:CWL_ANDROID_KEY_PASSWORD' : 'env:CWL_ANDROID_STORE_PASSWORD'];
  } else {
    // Android's debug key: the SDK's, else one made once in the cache (installable for testing, not for a store)
    let ks = join(homedir(), '.android', 'debug.keystore');
    if (!existsSync(ks)) {
      ks = join(cacheDir(), 'android-debug.keystore');
      if (!existsSync(ks)) {
        mkdirSync(dirname(ks), { recursive: true });
        run('keytool', ['-genkeypair', '-keystore', ks, '-storepass', 'android', '-alias', 'androiddebugkey', '-keypass', 'android',
          '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Android Debug,O=Android,C=US']);
      }
    }
    sign = ['--ks', ks, '--ks-key-alias', 'androiddebugkey', '--ks-pass', 'pass:android', '--key-pass', 'pass:android'];
  }
  run(tool('apksigner'), ['sign', ...sign, '--out', outFile, join(w, 'aligned.apk')]);
  run(tool('apksigner'), ['verify', outFile]);
  rmSync(outFile + '.idsig', { force: true });
  rmSync(w, { recursive: true, force: true });
  return { files: [outFile], kit: meta, debug: !o.keystore };
}

// ---------------------------------------------------------------------------------------------------- the exports
/**
 * @param {{ cart: string, targets: string[], out?: string, name?: string, zip?: boolean, release?: boolean,
 *   version?: string, project?: string, appId?: string, title?: string, appimage?: boolean, sign?: string,
 *   androidKit?: string, keystore?: string, keystoreAlias?: string, say?: (l: string) => void }} o
 * @returns {Promise<{ target: string, files: string[], dir?: string, launcher?: string, zip?: string }[]>}
 */
export async function exportNative(o) {
  const say = o.say || (() => {});
  const cart = resolve(o.cart);
  const info = gameInfo(cart, o);
  const targets = o.targets.map((t) => canonicalTarget(t, { release: o.release }));
  const outRoot = resolve(o.out || join(dirname(cart), o.release ? 'release' : 'export'));
  mkdirSync(outRoot, { recursive: true });
  const work = join(outRoot, `.work-${process.pid}`);
  const done = [];
  try {
    for (const target of targets) {
      if (o.release) {
        let r;
        if (target === 'wasc') {
          const f = join(outRoot, `${info.name}-${info.version}.wasc`);
          copyFileSync(cart, f);
          r = { files: [f] };
        } else if (target === 'android-arm64') {
          r = await androidApk(cart, join(outRoot, `${info.name}-${info.version}-android-arm64${o.keystore ? '' : '-debug'}.apk`), work, info, o, say);
        } else if (target.startsWith('linux')) r = await linuxRelease(target, cart, outRoot, work, info, o, say);
        else if (target.startsWith('windows')) r = await windowsRelease(target, cart, outRoot, work, info, o, say);
        else r = await macRelease(target, cart, outRoot, work, info, o, say);
        done.push({ target: RELEASE_NAME[target] || target, ...r });
        continue;
      }
      if (target === 'android-arm64') {
        const r = await androidApk(cart, join(outRoot, `${info.name}-android-arm64.apk`), work, info, o, say);
        done.push({ target, ...r });
        continue;
      }
      const dir = join(outRoot, `${info.name}-${target}`);
      const { launcher } = await desktopFolder(target, cart, dir, info, say);
      const made = { target, dir, launcher, files: [dir] };
      if (o.zip) made.zip = zipFolder(dir, `${info.name}-${target}`, `${dir}.zip`, { programs: [launcher] }), made.files.push(made.zip);
      done.push(made);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return done;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const VALUED = ['--target', '-o', '--name', '--version', '--project', '--app-id', '--title', '--sign', '--android-kit', '--keystore', '--keystore-alias'];
  const opt = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const positional = argv.filter((a, i) => !a.startsWith('-') && !VALUED.includes(argv[i - 1]));
  const usage = 'usage: node tools/export-native.mjs <game.wasc | game dir> [--target <target>[,...] | all] [-o <dir>] [--name <id>] [--zip] [--json]\n' +
    '       node tools/export-native.mjs <game.wasc | game dir> --release [--target ...|all] [-o <dir>] [--version <v>] [--project <dir>]\n' +
    '            [--app-id <id>] [--title <text>] [--no-appimage] [--sign auto|required|none] [--android-kit <dir|zip>]\n' +
    '            [--keystore <file> --keystore-alias <alias>]';
  if (argv.includes('-h') || argv.includes('--help') || positional.length !== 1) {
    let targets = '';
    try { targets = `\ntargets: ${allTargets({ release: true }).map((x) => RELEASE_NAME[x] ? `${x} (${RELEASE_NAME[x]})` : x).join(', ')} (wasc with --release)`; } catch { /* no pins */ }
    console.error(usage + targets);
    process.exit(argv.includes('-h') || argv.includes('--help') ? 0 : 2);
  }
  try {
    const say = (l) => console.error(l);
    const rel = argv.includes('--release');
    let cart = positional[0], project = opt('--project');
    if (existsSync(cart) && statSync(cart).isDirectory()) {
      project ||= cart;
      cart = (await pack({ game: cart, release: true, say })).out;
    }
    const t = opt('--target');
    const targets = !t ? (rel ? allTargets({ release: true }) : [nativeTarget()]) : t === 'all' ? (rel ? allTargets({ release: true }) : nativeTargets()) : t.split(',');
    const made = await exportNative({
      cart, targets, out: opt('-o'), name: opt('--name'), zip: argv.includes('--zip'), release: rel, version: opt('--version'), project,
      appId: opt('--app-id'), title: opt('--title'), appimage: !argv.includes('--no-appimage'), sign: opt('--sign'),
      androidKit: opt('--android-kit'), keystore: opt('--keystore'), keystoreAlias: opt('--keystore-alias'), say,
    });
    for (const m of made) {
      if (argv.includes('--json')) console.log(JSON.stringify(m));
      else if (m.launcher) console.log(`exported ${relative(process.cwd(), m.dir) || m.dir} (start it with ${m.launcher})${m.zip ? ` and ${relative(process.cwd(), m.zip)}` : ''}`);
      else for (const f of m.files) console.log(`${m.target}: ${relative(process.cwd(), f)} (${(statSync(f).size / 1048576).toFixed(1)} MB)${m.signed === false ? ', not signed' : ''}`);
    }
  } catch (e) {
    console.error(`export-native: ${e.message}`);
    process.exit(1);
  }
}
