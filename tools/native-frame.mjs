// Lantern Trail's frame outside romdev, for the native strategy: the game as a native program (the player with
// plain PUC Lua: no host links JIT code there) or as the cart inside wasmcart-native (V8, the runtime JIT), through
// the SDK's run-cart. Neither host returns debug state mid-run in a form both share, so the player measures itself:
// the debug request `lua_frames <n>` logs the frame period (render to render; these runs are not paced by a display)
// and the hook times over the last n frames, and this tool reads that line from the run's log. Prints one JSON line
// with `metrics` (ms): frame (period, median), frame95, hooks, fixed; a native run also gives the game's state at the
// last frame (game.hash, to hold against the cart's).
//
//   node tools/native-frame.mjs --host native|wcnative [--gpu webgpu|gl] [--tree build-rel] [--frames 900] [--window 600]
//        [--preset high] [--app lanterntrail_auto] [--log <file.jsonl>] [--label <text>] [--env '{"WASMCART_JIT":"0"}']
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sdkTools } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), GAME = join(ROOT, 'examples/lanterntrail');
const host = opt('host'), gpu = opt('gpu', 'webgpu'), tree = opt('tree', 'build-rel'), frames = +opt('frames', 900), window = +opt('window', 600), app = opt('app', 'lanterntrail_auto');
if (!['native', 'wcnative'].includes(host)) { console.error('usage: native-frame.mjs --host native|wcnative [--gpu webgpu|gl]'); process.exit(2); }
mkdirSync(join(GAME, 'out'), { recursive: true });
const log = join(GAME, 'out', `native-frame-${host}-${process.pid}.log`), state = join(GAME, 'out', `native-frame-${host}-${process.pid}.json`);
const args = [join(sdkTools(ROOT), 'run-cart.mjs'), '--host', host, '--app', app, '--frames', String(frames), '--gpu', gpu, '--log', log,
  '--start-cmds', `quality ${opt('preset', 'high')};@${frames - 2} lua_frames ${window}`,
  ...(host === 'native' ? ['--state', state, '--exe', join(GAME, tree, 'native', app)] : ['--cart', join(GAME, tree, 'cart-wgpu/carts', `${app}.wasc`)])];
// wasmcart-native's player: beside this checkout (or beside the main checkout when this is a worktree), unless
// CW_WCNATIVE / CW_WCNATIVE_WGPU already name one
const player = [join(ROOT, '..'), join(ROOT, '..', '..')].map((d) => join(d, 'wasmcart-native/build/wasmcart-run')).find((p) => existsSync(p));
const wcn = host === 'wcnative' && player ? { CW_WCNATIVE: process.env.CW_WCNATIVE || player, CW_WCNATIVE_WGPU: process.env.CW_WCNATIVE_WGPU || player } : {};
const r = spawnSync('node', args, { encoding: 'utf8', env: { ...process.env, ...wcn, CW_PROJECT_ROOT: GAME, ...JSON.parse(opt('env', '{}')) }, maxBuffer: 1 << 26 });
let text = '';
try { text = readFileSync(log, 'utf8'); } catch { /* no log */ }
const m = /lua_frames (\{.*\})/.exec(text);
if (r.status !== 0 || !m) { console.error(`native-frame: ${host} gave no lua_frames line (exit ${r.status}): ${(r.stderr || '').trim().split('\n').slice(-4).join(' | ')} ${text.trim().split('\n').slice(-3).join(' | ')}`); process.exit(1); }
const f = JSON.parse(m[1]);
const jit = /RUNTIME CODE GENERATION IS OFF/.test(text) ? 'off (the host refused)' : f.jit_compiled > 0 ? 'on' : 'none linked';
let game; // the game's state at the last frame (a native run reports it; wasmcart-native returns none)
try { const st = JSON.parse(readFileSync(state, 'utf8')); game = { ticks: st['game.ticks'], hash: st['game.hash'], lanterns: st['game.lanterns'] }; } catch { /* no state */ }
const out = { host, gpu, frames: f, jit, game, metrics: { frame: +(f.period_us_p50 / 1000).toFixed(4), frame95: +(f.period_us_p95 / 1000).toFixed(4), hooks: +(f.hooks_us_p50 / 1000).toFixed(4), fixed: +(f.fixed_us_p50 / 1000).toFixed(4) } };
out.ms = out.metrics.frame;
if (opt('log')) appendFileSync(resolve(opt('log')), JSON.stringify({ label: opt('label', host), ...out }) + '\n');
console.log(JSON.stringify(out));
