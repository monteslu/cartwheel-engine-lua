#!/usr/bin/env node
// cartwheel-lua: the one command a game maker types. A release's archive for a system carries it as a program
// (cartwheel-lua, cartwheel-lua.exe: this file under a Node runtime built into it, scripts/release.mjs `system`)
// with everything it uses beside it, so nothing else is installed; in a checkout it runs as
// `node tools/cartwheel-lua.mjs`.
//
//   cartwheel-lua new <dir>                  a new game: the starter template, named after the directory
//   cartwheel-lua run <dir>                  the game in a window on the native player; every save of a .lua file
//                                            goes into the running game (the dev loop)
//   cartwheel-lua pack <dir> [--release]     the game's cart (.wasc), for any wasmcart host
//   cartwheel-lua export <dir|cart> [...]    a standalone native game folder (tools/export-native.mjs)
//   cartwheel-lua dev <dir> [...]            the dev loop on a romdev server (tools/dev.mjs): for coding agents
//   cartwheel-lua --version | help [command]
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findNativePlayer, nativeTarget, release, ROOT } from './lib/release.mjs';
import { readProject } from './lib/project.mjs';
import { cli as packCli, pack } from './pack.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NAME = 'cartwheel-lua';

const HELP = {
  new: `${NAME} new <dir> [--name "<Title>"]
  Makes <dir> a new game from the starter template: main.lua (the code), main.cwscene (the world), project.cwproj
  (settings and the input map), roots.txt (what ships). The cart's name (app) is the directory's name.`,
  run: `${NAME} run <dir> [--gl] [--headless] [--frames <n> [--shot <file.ppm>]]
  Packs the game onto the dev player and opens it in a window on the native player (wasmcart-native). While it runs,
  every save of a .lua file goes into the running game: the files run again, \`persist\` and the nodes stay. A file
  that fails shows its error on screen and the game keeps the code it had. Close the window or press Ctrl+C to stop.
    --gl          draw with OpenGL ES instead of WebGPU (Vulkan, Metal or D3D12)
    --headless    no window (SDL's offscreen driver), no sound
    --frames <n>  run n frames, save the last (--shot, default <dir>/build/run-<n>.ppm) and exit: a check that the
                  game starts. No dev loop. Exit 0: drawn; 3: the player started the game but drew no frame (no GPU device
                  it can use: a server, a virtual machine); 1: the game failed, or the player did not start it`,
  pack: `${NAME} pack <dir> [--release] [-o <file.wasc>] [...]
  Packs the game into one .wasc file: build/<app>.wasc in the game's directory. A .wasc runs in any wasmcart host:
  a browser, Node, the native players, RetroArch. Without --release: the dev player (a Lua error shows on screen)
  and the source; with it: the optimized player and the Lua as bytecode, the cart to give to people.
  Every option of tools/pack.mjs passes through (--roots, --name, --version, --json, -q, ...).`,
  export: `${NAME} export <dir | game.wasc> [--target <t>[,<t>...] | all] [-o <dir>] [--zip] [...]
  A standalone native game folder: the release cart, the native player and a launcher. The default target is this
  system; others are downloaded once. A directory is packed with --release first. Every option of
  tools/export-native.mjs passes through.
    --release     every package a game's GitHub release attaches, into -o (default release/ beside the cart):
                  <app>-<v>.wasc, Linux .tar.gz and .AppImage (x64, arm64), Windows .zip, macOS .app zips (arm64,
                  x64; signed ad hoc on a Mac), the Android .apk (needs the Android SDK's build tools and a JDK).
                  --target picks some of them: wasc, linux-x64, linux-arm64, windows-x64, macos-arm64, macos-x64,
                  android-arm64`,
  dev: `${NAME} dev <dir> [--gpu gl|webgpu] [--play] [--shots <dir>] [--json] [...]
  The dev loop on a romdev server (ROMDEV_URL, default http://127.0.0.1:7331) instead of a window: what a coding
  agent uses (AGENTS.md). Every option of tools/dev.mjs passes through.`,
};

function usage() {
  const r = release();
  return `${NAME} ${r.version} (cartwheel engine ${r.engine}): make Lua games on cartwheel

  ${NAME} new <dir>              a new game from the starter template
  ${NAME} run <dir>              play it in a window; saves of its .lua files go into the running game
  ${NAME} pack <dir> [--release] its .wasc cart, for any wasmcart host (browser, native players, RetroArch)
  ${NAME} export <dir> [--target <t>|all]   a standalone native game folder (Linux, macOS, Windows);
                                 --release: every package of a release, Android too
  ${NAME} dev <dir>              the dev loop on a romdev server (for coding agents: AGENTS.md)
  ${NAME} --version
  ${NAME} help <command>         a command's options

The API reference is docs/api/README.md beside this program.`;
}

/** run one of the tools' scripts as if Node had been given it: its own argv, its own exit */
async function runScript(script, args) {
  const file = join(HERE, script);
  process.argv = [process.argv[0], file, ...args];
  await import(pathToFileURL(file).href);
}

const say = (l) => console.error(l);
const fail = (msg, code = 1) => { console.error(`${NAME}: ${msg}`); process.exit(code); };
const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);
const has = (n) => rest.includes(n);
const opt = (n) => { const i = rest.indexOf(n); return i < 0 ? undefined : rest[i + 1]; };
const positional = (valued) => rest.filter((a, i) => !a.startsWith('-') && !valued.includes(rest[i - 1]));

function versionText() {
  const r = release();
  let native = '';
  try { native = `, wasmcart-native ${(findNativeSync() || {}).version || '?'}`; } catch { /* no player for this machine */ }
  return `${NAME} ${r.version} (cartwheel engine ${r.engine}${native}; ${process.platform} ${process.arch}; Node ${process.version})`;
}
function findNativeSync() {
  const t = nativeTarget();
  const dir = join(ROOT, 'native', t);
  const lock = readFileSync(join(ROOT, 'scripts', 'deps.lock'), 'utf8').split(/\r?\n/).find((l) => l.startsWith(`wasmcart-native:${t} `));
  return lock ? { dir, version: lock.split(/\s+/)[2] } : null;
}

/** cmd new */
function newGame() {
  const [dir] = positional(['--name']);
  if (!dir) fail(`usage: ${HELP.new.split('\n')[0]}`, 2);
  const to = resolve(dir);
  if (existsSync(to) && (!statSync(to).isDirectory() || readdirSync(to).length)) fail(`${dir} is there already and is not an empty directory`);
  const template = join(ROOT, 'templates', 'starter');
  if (!existsSync(join(template, 'main.lua'))) fail(`no starter template at ${template}`);
  const app = basename(to).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'game';
  if (!/^[a-z_][a-z0-9_]*$/.test(app)) fail(`"${basename(to)}" gives the cart name "${app}": a game's directory name starts with a letter`);
  const title = opt('--name') || basename(to).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  cpSync(template, to, { recursive: true, filter: (src) => !/[\\/](build|out)$/.test(src) });
  const proj = join(to, 'project.cwproj');
  writeFileSync(proj, readFileSync(proj, 'utf8')
    .replace(/^name = .*$/m, `name = ${title}`)
    .replace(/^app = .*$/m, `app = ${app}`)
    .replace(/^app_id = .*$/m, `app_id = org.example.${app}`));
  const rel = relative(process.cwd(), to) || '.';
  console.log(`made ${rel}: ${title} (cart name ${app})\n  ${NAME} run ${rel}     play it; edit ${join(rel, 'main.lua')} while it runs`);
}

/** cmd run */
async function run() {
  const [dir] = positional(['--frames', '--shot', '--player']);
  if (!dir || !existsSync(join(dir, 'project.cwproj'))) fail(`usage: ${HELP.run.split('\n')[0]}\n(the game's directory holds project.cwproj and main.lua; ${NAME} new <dir> makes one)`, 2);
  const game = resolve(dir);
  const gpu = has('--gl') ? 'gl' : 'webgpu';
  let playerExe = opt('--player') || process.env.WASMCART_RUN;
  if (!playerExe) {
    const p = await findNativePlayer(nativeTarget(), { say });
    playerExe = join(p.dir, p.exe);
  }
  const app = readProject(game).app || basename(game);
  const frames = opt('--frames');
  if (frames !== undefined) {
    // a check that the game starts: a fixed number of frames, the last one saved, then the player ends
    const n = +frames;
    if (!(n > 0)) fail('--frames takes a number of frames above 0', 2);
    const r = await pack({ game, name: app, say: () => {} });
    const shot = resolve(opt('--shot') || join(game, 'build', `run-${n}.ppm`));
    mkdirSync(dirname(shot), { recursive: true });
    rmSync(shot, { force: true });
    const env = { ...process.env, ...(gpu === 'gl' ? { WASMCART_NO_WGPU: '1' } : {}), ...(has('--headless') ? { SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy' } : {}) };
    const t0 = performance.now();
    const child = spawn(playerExe, [r.out, '--shot', String(n), shot], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '', note = '', saved = false, stopped = false;
    const timers = [];
    const stop = (why) => {
      if (stopped) return;
      stopped = true;
      note = `${NAME}: ${why}`;
      child.kill('SIGTERM');
      timers.push(setTimeout(() => child.kill('SIGKILL'), 5000));
    };
    const onData = (d) => {
      log += d;
      // the frame is saved: the player goes on running after --shot, so it is asked to end (SIGTERM: it shuts down
      // as on a closed window), and killed if it has not within 5 s more
      if (!saved && new RegExp(`frame ${n} -> `).test(log)) { saved = true; timers.push(setTimeout(() => stop(`frame ${n} saved: the player was asked to end`), 500)); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const wait = 60 + Math.ceil(n / 10); // seconds: a slow software renderer draws 10 frames a second
    timers.push(setTimeout(() => stop(`no frame ${n} after ${wait} s: stopped`), wait * 1000));
    const code = await new Promise((res) => {
      child.on('error', (e) => { log += `\ncannot start ${playerExe}: ${e.message}`; res(-1); });
      child.on('close', (c, sig) => res(c ?? sig));
    });
    for (const t of timers) clearTimeout(t);
    const s = ((performance.now() - t0) / 1000).toFixed(1);
    const luaErr = /(?:^|\s)lua: [^\n]*?\.lua:\d+[^\n]*/m.exec(log);
    if ((code === 0 || saved) && existsSync(shot) && statSync(shot).size > 0) {
      if (luaErr) { console.error(log.slice(-3000)); fail(`${app} ran ${n} frames, with a Lua error: ${luaErr[0]}`); }
      console.log(`${app}: ${n} frames drawn on ${gpu} in ${s} s, the last saved to ${relative(process.cwd(), shot) || shot}`);
      return;
    }
    console.error(log.slice(-3000));
    if (note) console.error(note);
    if (luaErr) fail(`${app} failed: ${luaErr[0].trim()}`);
    // the player loaded the game and drew nothing: no device to draw with (a machine with no GPU or driver, a
    // display-less server), the message is the player's or its driver's
    const started = /wasmcart: (loaded|running) /.test(log);
    if (started || /no (suitable )?(gpu )?adapter|requestAdapter|failed to create (the )?(wgpu|webgpu|gl|egl|opengl)|could not (create|initiali[sz]e) (an? )?(egl|gl|opengl|gpu)|eglInitialize|no available video device|SDL_CreateWindow|No EGL|Couldn't find matching (EGL|GLX)/i.test(log)) {
      fail(`the player ${started ? 'started the game but drew no frame' : 'found no GPU'} on ${gpu} (exit ${code}): no device it can draw with on this machine? ${gpu === 'gl' ? 'try without --gl' : 'try --gl'}`, 3);
    }
    fail(`the player ended (exit ${code}) before frame ${n} was saved: its log is above`);
  }
  // the dev loop in a window: tools/dev.mjs on the native host, when the player takes requests while it runs
  const help = await new Promise((res) => {
    const c = spawn(playerExe, [], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('error', (e) => res(`cannot start ${playerExe}: ${e.message}`));
    c.on('close', () => res(out));
  });
  if (/cannot start/.test(help)) fail(help);
  const devArgs = [game, '--host', 'native', '--player', playerExe, '--gpu', gpu, ...(has('--headless') ? ['--headless'] : []), ...rest.filter((a) => ['--json', '--verbose', '--once'].includes(a))];
  if (/--debug-file/.test(help)) return runScript('dev.mjs', devArgs);
  // a player without --debug-file cannot take saves while it runs: the game is run as packed, and run again on a save
  console.error(`${NAME}: this native player (${playerExe}) cannot take saves while the game runs: each save restarts the game`);
  const { watch } = await import('node:fs');
  let child = null, again = false;
  const start = async () => {
    const r = await pack({ game, name: app, say });
    child = spawn(playerExe, [r.out], { stdio: 'inherit', env: { ...process.env, ...(gpu === 'gl' ? { WASMCART_NO_WGPU: '1' } : {}), ...(has('--headless') ? { SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy' } : {}) } });
    child.on('close', () => { if (again) { again = false; start(); } else process.exit(0); });
  };
  let timer = null;
  watch(game, { recursive: true }, (_e, f) => {
    if (!f || !f.endsWith('.lua') || /^build/.test(f)) return;
    clearTimeout(timer);
    timer = setTimeout(() => { again = true; child?.kill(); }, 100);
  });
  await start();
}

if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') {
  const topic = cmd === 'help' ? rest[0] : null;
  if (topic && !HELP[topic]) fail(`no command "${topic}": ${Object.keys(HELP).join(', ')}`, 2);
  console.log(topic ? HELP[topic] : usage());
  process.exit(!cmd ? 2 : 0);
} else if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  console.log(versionText());
} else if (has('--help') || has('-h')) {
  if (!HELP[cmd]) fail(`no command "${cmd}": ${Object.keys(HELP).join(', ')}`, 2);
  console.log(HELP[cmd]);
} else if (cmd === 'new') newGame();
else if (cmd === 'run') await run();
else if (cmd === 'pack') await packCli(rest);
else if (cmd === 'export') await runScript('export-native.mjs', rest);
else if (cmd === 'dev') await runScript('dev.mjs', rest);
else fail(`no command "${cmd}"; ${NAME} help lists them`, 2);
