// What a tick of Pirates' simulation costs, in C and in Lua, with no GPU: the native builds (the C game with its
// bench requests, ../../pirates-c/timed/bench.c; the Lua port on the native player, plain PUC Lua with no JIT) run a
// few frames under Mesa's software renderer and answer `pirates_bench <piece> <n>`: the whole tick of an AI race, and
// its pieces an object (a ship's AI and navigation, a ship's move, a ball, a crate, a shoreline query, the state hash).
// The state the two reach after the same ticks must be the same number (pirates.hash): the port is the C game here
// too, on another host and another Lua build than the carts.
// Printed for both; the check fails when the hashes differ or the Lua tick costs more than BOUND times the C tick
// (measured at 2.7 times on the interpreter; a wide bound: it is there to catch a release that makes Lua several times slower, not to hold a number; the
// frame times that matter are measured with a GPU, through the pool).
// Control, which must fail: the same bound applied to a tick count of one side made ten times larger.
//   node tests/simcost.mjs [--build lua|c] [--ticks 3600] [--bound 8]
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LUA = resolve(dirname(fileURLToPath(import.meta.url)), '..'), C = resolve(LUA, '../pirates-c');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const TICKS = +arg('--ticks', '3600'), BOUND = +arg('--bound', '8'), TREE = arg('--tree', 'build'), only = arg('--build', 'lua');
const PIECES = [['tick', TICKS], ['ai', 600], ['nav', 200], ['ships', 2000], ['shots', 500], ['goods', 2000], ['coast', 100], ['hash', 5000]];

function run(root, app) {
  const meta = join(root, TREE, 'native/apps', app + '.json');
  if (!existsSync(meta)) { console.error(`no native build of ${app} under ${root} (NATIVE=1 ./build.sh, or ONLY=pirates NATIVE=1 ./build.sh)`); process.exit(2); }
  const exe = JSON.parse(readFileSync(meta, 'utf8')).binary;
  // each piece twice: the second run is the one read (caches warm, and under a JIT the code compiled)
  const cmds = PIECES.flatMap(([p, n]) => [`pirates_bench ${p} ${n}`, `pirates_bench ${p} ${n}`]);
  const env = { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1', SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy', CW_GPU: 'gl', CW_FRAMES: '8', CW_FRAME_HZ: '60',
    CW_WARMUP_SPREAD: '0', CW_HOST_PREF: '320x180', PIRATES_SMALL: '1', CW_DEBUG_CMDS: cmds.join(';') };
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'WAYLAND_SOCKET', 'XAUTHORITY']) delete env[k]; // never the desktop
  const r = spawnSync(exe, [], { env, encoding: 'utf8', timeout: 1500000, maxBuffer: 1 << 26 });
  if (r.status !== 0) { console.error(`${app}: exit ${r.status}\n${((r.stdout || '') + (r.stderr || '')).slice(-2000)}`); process.exit(3); }
  // the run must have been the software renderer's (never a GPU: this check is the one that runs where there is none)
  const gl = /GL: [^|\n]*\| ([^|\n]*) \|/.exec(r.stdout + r.stderr);
  if (!gl || !/llvmpipe|softpipe|swiftshader/i.test(gl[1])) { console.error(`${app}: the run was not software rendered (${gl ? gl[1].trim() : 'no GL renderer line'})`); process.exit(3); }
  const out = {};
  for (const line of (r.stdout + r.stderr).split('\n')) {
    const at = line.indexOf('{"piece":');
    if (at < 0) continue;
    try { const j = JSON.parse(line.slice(at)); out[j.piece] = j; } catch { /* not a reply */ }
  }
  for (const [p] of PIECES) if (!out[p]) { console.error(`${app}: no reply to pirates_bench ${p}\n${(r.stdout + r.stderr).slice(-2000)}`); process.exit(3); }
  return out;
}

let fail = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); if (!ok) fail++; };
const c = run(C, 'pirates_timed_auto');
const us = (b) => b.us / b.n;
console.log(`C:   a tick ${us(c.tick).toFixed(2)} us (${TICKS} ticks of an AI race, native)`);
if (only !== 'lua') for (const [p] of PIECES) console.log(`  ${p.padEnd(8)} ${String(c[p].objects).padStart(4)} object(s)  ${c[p].ns_per_object.toFixed(1).padStart(10)} ns an object  (${(c[p].us / c[p].n).toFixed(2)} us a call)`);
if (only === 'lua') {
  const l = run(LUA, 'pirates_auto');
  console.log(`Lua: a tick ${us(l.tick).toFixed(2)} us (native player, PUC Lua interpreter, no JIT)`);
  console.log('piece      objects   C ns/object   Lua ns/object   Lua/C');
  for (const [p] of PIECES)
    console.log(`${p.padEnd(10)} ${String(c[p].objects).padStart(7)} ${c[p].ns_per_object.toFixed(1).padStart(13)} ${l[p].ns_per_object.toFixed(1).padStart(15)} ${(l[p].ns_per_object / c[p].ns_per_object).toFixed(1).padStart(7)}`);
  check('the same state after the same ticks, C and Lua (native, no GPU)', c.tick.hash === l.tick.hash && c.tick.hash !== 0, `pirates.hash ${c.tick.hash} and ${l.tick.hash} after ${TICKS} ticks`);
  const ratio = us(l.tick) / us(c.tick);
  check(`a Lua tick costs under ${BOUND} times a C tick`, ratio < BOUND, `${ratio.toFixed(1)} times (${us(l.tick).toFixed(1)} us against ${us(c.tick).toFixed(1)} us; ${(us(l.tick) / 16666.7 * 100).toFixed(2)}% of a 60 Hz frame)`);
  check('control: ten times the cost would fail the bound', ratio * 10 >= BOUND, `${(ratio * 10).toFixed(1)} times`);
}
console.log(fail ? `${fail} FAILED` : 'all ok');
process.exit(fail ? 1 : 0);
