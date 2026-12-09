// What packing bytecode buys at start: two carts of the same game (one packing .lua source, one packing
// bytecode) loaded several times each through romdev. Per cart, medians of
//   compile_us  turning the files into functions (parsing source, or reading bytecode): host.lua.compile_us
//   load_us     that plus running the files' top level: host.lua.load_us
//   first_ms    the whole load as the client sees it, to the first frame (wasm compile, engine start, assets)
// and, with --hash, game.hash at the frames given, which must be the same in both (the same game).
//
//   node tools/startup.mjs <source cart> <bytecode cart> [--gpu gl] [--runs 7] [--hash 300,600,700,900]
import { resolve } from 'node:path';
import { Romdev } from '../examples/lanterntrail/tests/lib/romdev.mjs';
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const carts = { source: resolve(argv[0]), bytecode: resolve(argv[1]) };
const gpu = opt('gpu', 'gl'), runs = +opt('runs', 7), frames = opt('hash', '').split(',').filter(Boolean).map(Number);
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const out = {};
for (let i = 0; i < runs; i++) // interleaved, so a busy moment on the host touches both
  for (const [name, cart] of Object.entries(carts)) {
    const t0 = performance.now();
    const r = await Romdev.load({ cart, gpu, label: 'startup' });
    const first = performance.now() - t0;
    try {
      const f = await r.fields();
      const o = (out[name] ||= { compile_us: [], load_us: [], first_ms: [], errors: 0 });
      o.compile_us.push(f['host.lua.compile_us']), o.load_us.push(f['host.lua.load_us']), o.first_ms.push(first);
      o.errors += f['lua.errors'];
      if (i === 0 && frames.length) {
        o.hash = {};
        for (const fr of frames) { await r.stepTo(fr); o.hash[fr] = (await r.fields())['game.hash']; }
      }
    } finally { await r.close(); }
  }
const row = (name) => ({ cart: name, runs, compile_us: +median(out[name].compile_us).toFixed(0), load_us: +median(out[name].load_us).toFixed(0), first_ms: +median(out[name].first_ms).toFixed(0),
  compile_us_all: out[name].compile_us.map((v) => +v.toFixed(0)), errors: out[name].errors, ...(out[name].hash ? { hash: out[name].hash } : {}) });
const s = row('source'), b = row('bytecode');
console.log(JSON.stringify(s));
console.log(JSON.stringify(b));
const same = !frames.length || JSON.stringify(s.hash) === JSON.stringify(b.hash);
console.log(JSON.stringify({ gpu, compile_saved_us: s.compile_us - b.compile_us, compile_ratio: +(s.compile_us / b.compile_us).toFixed(1), load_saved_us: s.load_us - b.load_us, same_game: same }));
process.exit(same && !s.errors && !b.errors ? 0 : 1);
