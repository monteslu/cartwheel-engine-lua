// Load a cart into romdev, run it and print what it says: debug fields, the
// replies to debug requests, optional screenshots.
//
//   node tools/probe.mjs <cart.wasc> [--gpu gl|webgpu] [--frames 300] [--fields <regex>]
//        [--cmd "<debug request>"]... [--then <frames>] [--shot <png>] [--seed <n>|none]
// --cmd requests are sent after --frames; --then steps on afterwards (before the fields are read).
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const all = (n) => argv.flatMap((a, i) => (a === '--' + n ? [argv[i + 1]] : []));
const cart = (await import('node:path')).resolve(argv[0]);
const seed = opt('seed', '1');
const r = await Romdev.load({ cart, gpu: opt('gpu', 'gl'), label: 'probe', seed: seed === 'none' ? null : +seed });
try {
  await r.step(+opt('frames', 300));
  for (const c of all('cmd')) {
    try { console.log(`> ${c}\n${JSON.stringify(await r.command(c))}`); } catch (e) { console.log(`> ${c}\nERROR ${e.message}`); }
  }
  if (+opt('then', 0)) await r.step(+opt('then', 0));
  const f = await r.fields();
  const re = new RegExp(opt('fields', '.'));
  console.log(JSON.stringify(Object.fromEntries(Object.entries(f).filter(([k]) => re.test(k)))));
  const shot = opt('shot', '');
  if (shot) (await import("node:fs")).mkdirSync((await import("node:path")).dirname((await import("node:path")).resolve(shot)), { recursive: true });
  if (shot) console.log('shot', await r.shot(shot));
} finally {
  await r.close();
}
