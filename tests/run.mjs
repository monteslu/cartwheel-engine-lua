// Every check of the repository, each with its control. One line per result; exit 1 when any failed.
//
//   node tests/run.mjs static              no GPU: the generated files are current, the coverage check and its
//                                          controls, the binding test covers every header family, tools/pack.mjs
//                                          packs as the engine's build does (needs a built player: ./build.sh), the
//                                          release rules (scripts/release.mjs), every release package of the starter
//                                          template carries its cart (tests/export.mjs)
//   node tests/run.mjs gpu [--gpu gl|webgpu|both] [--tree build|build-rel]
//                                          through romdev: Lantern Trail in Lua plays the C game (game.hash),
//                                          the generated bindings answer as C does
//   node tests/run.mjs bench [--gpu gl]    through romdev, release carts: the boundary-cost gate, and its control
//                                          (a player that reads struct fields the slow way must fail it)
//   node tests/run.mjs packed [--gpu gl|webgpu|both]
//                                          through romdev: Glow Yard, a game never compiled, packed onto the release
//                                          player draws everything; its control, the same game on a player with one
//                                          game's program table (BUILD=build-pergame CMAKE_ARGS=-DCWL_FULL_PLAYER=OFF
//                                          ONLY=lua ./build.sh), must report missing programs
//   node tests/run.mjs                     static, then gpu
// Lantern Trail's own checks (a newcomer can finish it, grounding, flashes, text, gates) are
// examples/lanterntrail/tests/run.mjs.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const what = argv.filter((a) => !a.startsWith('--') && !['gl', 'webgpu', 'both', 'build', 'build-rel'].includes(a));
const opt = (n) => { const i = argv.indexOf('--' + n); return i < 0 ? [] : ['--' + n, argv[i + 1]]; };
let failed = 0;
const node = (args, { quiet = false } = {}) => {
  const r = spawnSync('node', args, { cwd: ROOT, encoding: 'utf8' });
  if (!quiet) process.stdout.write(r.stdout + r.stderr);
  return r;
};
const check = (args) => { if (node(args).status !== 0) failed++; };
/** a control: the command must FAIL, and its output must say why (so it failed for the reason meant) */
const control = (name, args, mustSay) => {
  const r = node(args, { quiet: true });
  const out = r.stdout + r.stderr;
  const ok = r.status !== 0 && mustSay.test(out);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} control ${name}: ${ok ? `fails, as it must (${(out.match(mustSay) || [''])[0].slice(0, 140)})` : r.status === 0 ? 'passed, and must not' : 'failed, but not for the reason meant:\n' + out.slice(0, 600)}`);
};

function staticChecks() {
  check(['tools/gen-bindings.mjs', '--check']);
  check(['tests/coverage.mjs']);
  // controls of the coverage check, on copies: nothing in the repository is touched
  mkdirSync(join(ROOT, 'out'), { recursive: true });
  const dir = mkdtempSync(join(ROOT, 'out', 'coverage-control-')); // out/ is ignored by git
  try {
    // 1. one binding dropped from the generated files
    cpSync(join(ROOT, 'player/gen'), join(dir, 'gen'), { recursive: true });
    const f = join(dir, 'gen', 'bind_scene.c');
    const src = readFileSync(f, 'utf8');
    if (!src.includes('  { "node_get", l_cw_node_get },\n')) { failed++; console.log('FAIL control dropped binding: player/gen/bind_scene.c does not register node_get'); }
    writeFileSync(f, src.replace('  { "node_get", l_cw_node_get },\n', ''));
    control('a binding dropped from player/gen', ['tests/coverage.mjs', '--gen', join(dir, 'gen')], /cw_node_get should be bound but .* does not register cw\.node_get/);
    // 2. a function that is neither bound nor listed (one line taken out of the exclusions)
    const ex = readFileSync(join(ROOT, 'api/exclusions.txt'), 'utf8').split('\n');
    const at = ex.findIndex((l) => /^\w+:/.test(l));
    writeFileSync(join(dir, 'short.txt'), ex.filter((_, i) => i !== at).join('\n'));
    control('a function neither bound nor listed', ['tests/coverage.mjs', '--exclusions', join(dir, 'short.txt')], /is neither bound nor listed/);
    // 3. the list only shrinks: a bound function added to it
    writeFileSync(join(dir, 'grown.txt'), ex.join('\n') + '\ncw_node_get: a binding somebody wanted to park here\n');
    control('a bound function listed in the exclusions', ['tests/coverage.mjs', '--exclusions', join(dir, 'grown.txt')], /cw_node_get is bound now and still listed/);
    // 4. a reason that is not the generator's own
    const li = ex.findIndex((l) => /^\w+:/.test(l));
    writeFileSync(join(dir, 'reason.txt'), ex.map((l, i) => (i === li ? l.replace(/:.*/, ': because') : l)).join('\n'));
    control('an exclusion with a made-up reason', ['tests/coverage.mjs', '--exclusions', join(dir, 'reason.txt')], /the generator's reason is/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  check(['tests/bindings.mjs', '--static']);
  control('the binding test with one family left out', ['tests/bindings.mjs', '--static', '--without', 'hex'], /none for: hex/);
  // the pack tool against the engine's own packing, and what it must refuse
  check(['tests/pack.mjs']);
  control('the pack test with one packed file changed', ['tests/pack.mjs', '--control', 'same'], /FAIL pack: the tool's cart[^\n]*/);
  control('the pack test reading a dev pack as a release', ['tests/pack.mjs', '--control', 'bytecode'], /FAIL pack --release[^\n]*/);
  control('packing a game whose roots list no main.lua', ['tests/pack.mjs', '--control', 'missing-root'], /lists no main\.lua/);
  control('a release pack of a .lua file that does not compile', ['tests/pack.mjs', '--control', 'syntax'], /main\.lua:\d+: syntax error[^\n]*/);
  control('packing onto a file that is no cart', ['tests/pack.mjs', '--control', 'not-a-cart'], /is not a ZIP archive/);
  if (process.platform === 'linux') control('the asset packer with Windows\' rename, twice into one staging with main.lua changed', ['tests/pack.mjs', '--control', 'windows-rename'], /cwpack: cannot write \S*assets\/main\.lua/);
  // the release rules: a tag's engine part is the pinned SDK's, and the changelog has its section
  check(['scripts/release.mjs', 'check', '--self-test']);
  check(['tests/export.mjs']);
  control('a release whose Windows package carries another game\'s cart', ['tests/export.mjs', '--control', 'other-cart'], /FAIL export: mygame-0\.1\.0-windows-x64\.zip: its cart is not the released \.wasc/);
  // the template's emulator check (CI's android-launch job), on logcats of a real emulator run: a launch that loaded
  // its cart passes, and so does one where some other process crashed; the arm64 APK's SIGILL under the x86_64
  // image's ARM translation, and a launch whose cart never loaded, must fail
  const alog = join(ROOT, 'tests/fixtures/android'), launch = 'templates/starter/tests/android-launch.mjs';
  const adir = mkdtempSync(join(ROOT, 'out', 'android-launch-'));
  try {
    const ok = readFileSync(join(alog, 'ok.logcat'), 'utf8');
    check([launch, '--check', join(alog, 'ok.logcat')]);
    writeFileSync(join(adir, 'other.logcat'), ok + '12-09 19:30:58.000   901   933 F libc    : Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR) in tid 933 (binder), pid 901 (vendor.thing)\n');
    check([launch, '--check', join(adir, 'other.logcat')]);
    control('the emulator check on the arm64 APK\'s crash (SIGILL in the ARM translation)', [launch, '--check', join(alog, 'crash-sigill.logcat')], /FAIL android launch: native crash: Fatal signal 4 \(SIGILL\)[^\n]*/);
    writeFileSync(join(adir, 'noload.logcat'), ok.split('\n').filter((l) => !l.includes('wasmcart: imported memory')).join('\n'));
    control('the emulator check on a launch whose cart never loaded', [launch, '--check', join(adir, 'noload.logcat')], /its cart never loaded/);
  } finally { rmSync(adir, { recursive: true, force: true }); }
}
function packedChecks() {
  check(['tests/packed.mjs', ...opt('gpu'), '--control', join(ROOT, 'examples/lanterntrail/build-pergame/cart-wgpu/carts/lanterntrail.wasc')]);
}
function gpuChecks() {
  check(['tests/identity.mjs', ...opt('gpu'), ...opt('tree')]);
  check(['tests/bindings.mjs', ...opt('gpu'), ...opt('tree')]);
}
function benchChecks() {
  check(['tests/bench-gate.mjs', '--tree', 'build-rel', ...opt('gpu')]);
  control('the benchmark gate on a player that reads struct fields with lua_getfield', ['tests/bench-gate.mjs', '--tree', 'build-slow', ...opt('gpu')], /FAIL bench struct[^\n]*/);
}
const run = what.length ? what : ['static', 'gpu'];
for (const w of run) {
  if (w === 'static') staticChecks();
  else if (w === 'gpu') gpuChecks();
  else if (w === 'bench') benchChecks();
  else if (w === 'packed') packedChecks();
  else { console.error(`unknown check ${w} (static, gpu, bench, packed)`); process.exit(2); }
}
console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);
