// Where the tools find what a game is packed with, in a checkout of this repository, in a released tools
// archive and in a release's archive for one system (cartwheel-lua-<v>-<target>, which carries everything: player/,
// engine/bin/cwpack, native/<target>/) alike: the player cart, the engine's asset packer for this machine, the
// bytecode compiler and the native player. What is not there already is downloaded once into a cache, each file checked against its
// SHA-256 (scripts/deps.lock pins the engine's and wasmcart-native's; a release's own files are pinned by the
// release.json its tools archive carries).
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { untar, unzip } from './archive.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPO = 'monteslu/cartwheel-engine-lua';

/** scripts/deps.lock: name -> { url, version, sha256 } */
export function pins() {
  const out = new Map();
  for (const line of readFileSync(join(ROOT, 'scripts', 'deps.lock'), 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [name, url, version, sha256] = line.trim().split(/\s+/);
    out.set(name, { url, version, sha256 });
  }
  return out;
}
/** the engine release this tree is built on ("0.117.8"): the pinned cart SDK's */
export function engineVersion() {
  const p = pins().get('cartwheel-sdk:cart-wgpu');
  if (!p) throw new Error('scripts/deps.lock pins no cartwheel-sdk:cart-wgpu');
  return p.version.replace(/^v/, '');
}
/**
 * This copy of the tools: a released archive carries release.json ({ version, engine, players: { release, dev }: each
 * { file, sha256 } }); a checkout has none and is "<engine>-dev".
 */
export function release() {
  const f = join(ROOT, 'release.json');
  if (existsSync(f)) return { released: true, ...JSON.parse(readFileSync(f, 'utf8')) };
  return { released: false, version: `${engineVersion()}-dev`, engine: engineVersion(), players: {} };
}

/**
 * The systems a release has an archive for (cartwheel-lua-<version>-<system>), each with the names the engine's SDK,
 * wasmcart-native and Node give it. sdk null: the engine release ships no SDK for it, and the archive's asset packer
 * is built from the engine's source (scripts/build-cwpack.sh).
 */
export const SYSTEMS = {
  'linux-x64': { sdk: 'linux-x64', native: 'linux-x86_64', ext: 'tar.gz', exe: 'cartwheel-lua' },
  'linux-arm64': { sdk: 'linux-arm64', native: 'linux-aarch64', ext: 'tar.gz', exe: 'cartwheel-lua' },
  'macos-arm64': { sdk: 'macos-arm64', native: 'macos-aarch64', ext: 'tar.gz', exe: 'cartwheel-lua' },
  'macos-x64': { sdk: null, native: 'macos-x86_64', ext: 'tar.gz', exe: 'cartwheel-lua' },
  'windows-x64': { sdk: 'windows-x64', native: 'windows-x86_64', ext: 'zip', exe: 'cartwheel-lua.exe' },
};
/** a system's archive in a release */
export const systemArchive = (version, system) => `cartwheel-lua-${version}-${system}.${SYSTEMS[system].ext}`;
/** the system (a SYSTEMS key) of the machine the tools run on */
export function hostSystem(platform = process.platform, arch = process.arch) {
  const os = { linux: 'linux', darwin: 'macos', win32: 'windows' }[platform];
  const s = `${os}-${arch === 'arm64' && os === 'windows' ? 'x64' : arch}`;
  if (!SYSTEMS[s]) throw new Error(`no cartwheel-lua archive for ${platform} ${arch} (there are: ${Object.keys(SYSTEMS).join(', ')})`);
  return s;
}

/** the engine SDK target of the machine the tools run on (the hosts the engine ships its asset packer for) */
export function hostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'linux' && arch === 'arm64') return 'linux-arm64';
  if (platform === 'darwin' && arch === 'arm64') return 'macos-arm64';
  if (platform === 'win32' && (arch === 'x64' || arch === 'arm64')) return 'windows-x64'; // (Windows on ARM runs x64 programs)
  throw new Error(`the engine ships no asset packer for ${platform} ${arch} (it does for Linux x64 and arm64, macOS on Apple silicon and Windows x64): pack on one of those, or pass --cwpack <a cwpack built from the engine's source>`);
}
/** the wasmcart-native target of a machine, as that project names its release archives */
export function nativeTarget(platform = process.platform, arch = process.arch) {
  const os = { linux: 'linux', darwin: 'macos', win32: 'windows' }[platform], cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch];
  if (!os || !cpu) throw new Error(`no wasmcart-native build for ${platform} ${arch}`);
  return `${os}-${cpu}`;
}
/** every target the pinned wasmcart-native release has an archive for */
export const nativeTargets = () => [...pins().keys()].filter((k) => k.startsWith('wasmcart-native:')).map((k) => k.slice(16));

export function cacheDir() {
  if (process.env.CWL_CACHE) return resolve(process.env.CWL_CACHE);
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'cartwheel-lua', 'cache');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'cartwheel-lua');
  return join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'cartwheel-lua');
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
/** a URL's bytes, checked against a SHA-256 (the download is refused when it differs) */
export async function download(url, want, say = () => {}) {
  say(`downloading ${url}`);
  let res;
  try { res = await fetch(url, { redirect: 'follow' }); } catch (e) { throw new Error(`cannot download ${url}: ${e.cause?.message || e.message}`); }
  if (!res.ok) throw new Error(`cannot download ${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256(buf);
  if (want && got !== want) throw new Error(`${url}: its SHA-256 is ${got}, not the pinned ${want}: refused`);
  return buf;
}
/** a file in the cache, downloaded when it is not there (written under another name first, so a download cut short is never taken for the file) */
async function cached(file, url, want, say) {
  if (existsSync(file) && (!want || sha256(readFileSync(file)) === want)) return file;
  const buf = await download(url, want, say);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, buf);
  renameSync(`${file}.part`, file);
  return file;
}

/**
 * The engine's asset packer for this machine and the directory its "@engine/..." roots are read from.
 * In order: the path given (or CWL_CWPACK), this checkout's fetched SDK, the cache, a download of the pinned SDK
 * (only bin/ and the engine's fonts are unpacked).
 * @returns {Promise<{ cwpack: string, engineRoot: string }>}
 */
export async function findCwpack({ given = process.env.CWL_CWPACK, say = () => {} } = {}) {
  if (given) {
    const cwpack = resolve(given);
    if (!existsSync(cwpack)) throw new Error(`no asset packer at ${cwpack}`);
    return { cwpack, engineRoot: resolve(dirname(cwpack), '..') };
  }
  // a system's archive carries the packer for its system (Intel Macs included: built from the engine's source)
  for (const exe of ['cwpack', 'cwpack.exe']) {
    if (existsSync(join(ROOT, 'engine', 'bin', exe))) return { cwpack: join(ROOT, 'engine', 'bin', exe), engineRoot: join(ROOT, 'engine') };
  }
  const host = hostTarget(), exe = host.startsWith('windows') ? 'cwpack.exe' : 'cwpack';
  const local = join(ROOT, 'deps', 'cartwheel-sdk', host);
  if (existsSync(join(local, 'bin', exe))) return { cwpack: join(local, 'bin', exe), engineRoot: local };
  const pin = pins().get(`cartwheel-sdk:${host}`);
  if (!pin) throw new Error(`scripts/deps.lock pins no cartwheel-sdk:${host}`);
  const dir = join(cacheDir(), `engine-${pin.version}`, host), stamp = join(dir, '.sha256');
  if (!existsSync(join(dir, 'bin', exe)) || !existsSync(stamp) || readFileSync(stamp, 'utf8').trim() !== pin.sha256) {
    const buf = await download(pin.url, pin.sha256, say);
    rmSync(dir, { recursive: true, force: true });
    untar(buf, dir, { strip: 1, filter: (p) => p.startsWith('bin/') || p.startsWith('deps/fonts/') || p === 'LICENSE' || p === 'NOTICE' || p === 'manifest.json' });
    if (!existsSync(join(dir, 'bin', exe))) throw new Error(`${pin.url} holds no bin/${exe}`);
    try { chmodSync(join(dir, 'bin', exe), 0o755); } catch { /* a file system without modes */ }
    writeFileSync(stamp, pin.sha256 + '\n');
  }
  return { cwpack: join(dir, 'bin', exe), engineRoot: dir };
}

/**
 * The player cart a game is packed onto: the release one (optimized, errors to the log) or the dev one (errors on
 * screen, links in seconds when built here). In order: the path given (or CWL_PLAYER), a player built in this
 * checkout (./build.sh leaves it in build/player/), the cache, a download from this release.
 * @param {'release' | 'dev'} kind
 */
export async function findPlayer(kind, { given = process.env.CWL_PLAYER, say = () => {} } = {}) {
  if (given) {
    if (!existsSync(given)) throw new Error(`no player cart at ${given}`);
    return resolve(given);
  }
  const built = join(ROOT, 'build', 'player', `player-${kind}.wasc`);
  if (existsSync(built)) return built;
  const rel = release();
  if (!rel.released) {
    throw new Error(`no ${kind} player cart: build it (${kind === 'release' ? 'RELEASE=1 BUILD=build-rel ./build.sh' : './build.sh'} leaves build/player/player-${kind}.wasc), ` +
      'or pass --player <a player .wasc from a release>');
  }
  const p = rel.players[kind];
  if (!p) throw new Error(`release.json names no ${kind} player`);
  const bundled = join(ROOT, 'player', p.file); // a system's archive carries both players
  if (existsSync(bundled)) {
    if (sha256(readFileSync(bundled)) !== p.sha256) throw new Error(`${bundled}: its SHA-256 is not the one release.json names: refused (unpack the archive again)`);
    return bundled;
  }
  return cached(join(cacheDir(), rel.version, p.file), `https://github.com/${REPO}/releases/download/v${rel.version}/${p.file}`, p.sha256, say);
}

/** the bytecode compiler (the player's own Lua as a WASI program): a released archive's tools/luac.wasm, or this checkout's build */
export function findLuac(given = process.env.CWL_LUAC) {
  for (const f of [given, join(ROOT, 'tools', 'luac.wasm'), join(ROOT, 'build', 'tools', 'luac.wasm')]) if (f && existsSync(f)) return resolve(f);
  throw new Error('no bytecode compiler (luac.wasm): ./build.sh builds it in a checkout, a released tools archive carries it; --luac <file> names another');
}

/**
 * wasmcart-native's released player for a target, unpacked in the cache: the directory holding wasmcart-run (or
 * wasmcart-run.exe) and its wgpu/ directory.
 * @param {string} target linux-x86_64, linux-aarch64, macos-aarch64, macos-x86_64 or windows-x86_64
 */
export async function findNativePlayer(target, { say = () => {} } = {}) {
  const pin = pins().get(`wasmcart-native:${target}`);
  if (!pin) throw new Error(`wasmcart-native has no release archive for ${target} (it has: ${nativeTargets().join(', ')})`);
  const dir = join(cacheDir(), `wasmcart-native-${pin.version}`, target), stamp = join(dir, '.sha256');
  const exe = target.startsWith('windows') ? 'wasmcart-run.exe' : 'wasmcart-run';
  const bundled = join(ROOT, 'native', target); // a system's archive carries its own system's player
  if (existsSync(join(bundled, exe))) return { dir: bundled, exe, version: pin.version };
  if (!existsSync(join(dir, exe)) || !existsSync(stamp) || readFileSync(stamp, 'utf8').trim() !== pin.sha256) {
    const buf = await download(pin.url, pin.sha256, say);
    rmSync(dir, { recursive: true, force: true });
    if (pin.url.endsWith('.zip')) unzip(buf, dir); else untar(buf, dir);
    if (!existsSync(join(dir, exe))) throw new Error(`${pin.url} holds no ${exe}`);
    writeFileSync(stamp, pin.sha256 + '\n');
  }
  return { dir, exe, version: pin.version };
}

/** a file scripts/deps.lock pins, downloaded once into the cache (the AppImage runtimes) */
export async function pinnedFile(name, { say = () => {} } = {}) {
  const pin = pins().get(name);
  if (!pin) throw new Error(`scripts/deps.lock pins no ${name}`);
  return cached(join(cacheDir(), name.replace(/[:]/g, '-') + '-' + pin.version), pin.url, pin.sha256, say);
}

/**
 * The Android player kit (scripts/android-player.sh): a directory with kit.json, AndroidManifest.xml, classes.dex,
 * lib/arm64-v8a/ and res/. In order: the path given (or CWL_ANDROID_KIT; a directory or its .zip), one built in this
 * checkout (build/android/kit), the cache, a download from this release (release.json names it).
 */
export async function findAndroidKit({ given = process.env.CWL_ANDROID_KIT, say = () => {} } = {}) {
  const isKit = (d) => existsSync(join(d, 'kit.json')) && existsSync(join(d, 'classes.dex'));
  if (given) {
    const g = resolve(given);
    if (existsSync(g) && isKit(g)) return g;
    if (existsSync(g) && g.endsWith('.zip')) {
      const dir = join(cacheDir(), 'android-kit-' + sha256(readFileSync(g)).slice(0, 16));
      if (!isKit(dir)) { rmSync(dir, { recursive: true, force: true }); unzip(readFileSync(g), dir, { strip: 1 }); }
      if (isKit(dir)) return dir;
    }
    throw new Error(`${given} is not an Android player kit (a directory or .zip scripts/android-player.sh makes)`);
  }
  const built = join(ROOT, 'build', 'android', 'kit');
  if (isKit(built)) return built;
  const rel = release();
  if (!rel.released || !rel.android) {
    throw new Error('no Android player kit: build it (scripts/android-player.sh leaves build/android/kit; it needs the Android NDK), ' +
      'or pass --android-kit <a cartwheel-lua-android .zip from a release>');
  }
  const dir = join(cacheDir(), rel.version, 'android-kit'), stamp = join(dir, '.sha256');
  if (!isKit(dir) || !existsSync(stamp) || readFileSync(stamp, 'utf8').trim() !== rel.android.sha256) {
    const buf = await download(`https://github.com/${REPO}/releases/download/v${rel.version}/${rel.android.file}`, rel.android.sha256, say);
    rmSync(dir, { recursive: true, force: true });
    unzip(buf, dir, { strip: 1 });
    if (!isKit(dir)) throw new Error(`${rel.android.file} is not an Android player kit`);
    writeFileSync(stamp, rel.android.sha256 + '\n');
  }
  return dir;
}
