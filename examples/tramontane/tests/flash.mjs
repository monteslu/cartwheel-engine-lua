// No strobe: Tramontane against the photosensitive flash rules (WCAG 2.3.1 and the Harding thresholds), through the
// engine's flash-check on romdev (the SDK's tools/flash-check.mjs), every frame checked, held to 2 flashes a second
// (under the rules' 3). Two runs:
//   - the self-playing game for twenty seconds: ships sailing and sinking, winds flying between the fleets, the marks
//     on the chart, the result banner swelling in, the next game set out;
//   - a person's match where the how-to-play card opens and closes on its own every half second (BK_RULES_CYCLE=30:
//     the card growing out of its hint and back, its dim swelling and fading).
// flash-check runs its own CONTROL on the same frames with an 8 Hz full-screen strobe added, which must fail; it exits
// 0 only when the run passes and the control fails.
//
//   node tests/flash.mjs [--gpu gl|webgpu|gl,webgpu]      (TM_BUILD=lua|c picks the build)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gpusArg, projectDir, sdkTools, BUILD } from './lib/romdev.mjs';

const PROJ = projectDir(), OUT = join(PROJ, 'out', 'flash');
mkdirSync(OUT, { recursive: true });
const RUNS = [
  ['play', 'tramontane_auto', {}, 1200, 2, 'twenty seconds of the self-playing game'],
  ['rules-card', 'tramontane', { TRAMONTANE_SEATS: 'p,c1', BK_RULES_CYCLE: '30' }, 900, 300, 'ten seconds of the how-to-play card opening and closing every half second'],
];
let failed = 0;
for (const gpu of gpusArg(process.argv)) {
  for (const [name, app, env, frames, from, what] of RUNS) {
    const json = join(OUT, `${name}-${gpu}.json`);
    rmSync(json, { force: true });
    const r = spawnSync(process.execPath, [join(sdkTools(), 'flash-check.mjs'), '--host', 'romdev', '--app', app, '--gpu', gpu, '--frames', String(frames), '--from', String(from),
      '--max-flashes', '2', ...(Object.keys(env).length ? ['--env', JSON.stringify(env)] : []), '--json', json, '--label', `tramontane ${name} (${BUILD}, ${gpu})`],
    { encoding: 'utf8', env: { ...process.env, CW_PROJECT_ROOT: PROJ }, timeout: 1500000 });
    const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
    if (out) console.log(out.split('\n').map((l) => '     ' + l).join('\n'));
    if (!existsSync(json)) { console.log(`FAIL flash ${BUILD} ${gpu} ${name}: flash-check wrote no result (exit ${r.status})`); process.exit(r.status === 3 ? 3 : 1); }
    const res = JSON.parse(readFileSync(json, 'utf8'));
    if (r.status !== 0 || res.ok !== true) { failed++; console.log(`FAIL flash ${BUILD} ${gpu} ${name}: ${(res.problems || []).join('; ') || `exit ${r.status}`}`); }
    else console.log(`ok   flash ${BUILD} ${gpu} ${name}: ${what} pass at 2 flashes a second, and the strobe control failed as it must`);
  }
}
process.exit(failed ? 1 : 0);
