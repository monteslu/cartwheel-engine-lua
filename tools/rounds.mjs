// Several builds measured against each other in one go: each side is a tools/measure.mjs call (or any command that
// prints a last JSON line with `metrics`), run in rounds, the order reversed every other round (A B C, then C B A:
// a slow drift cancels out of each pair). Every measurement goes to the log; the summary pairs each side with the
// first one round by round: the mean difference and its 95% interval, per metric.
//
//   node tools/rounds.mjs --log out/x.jsonl [--rounds 8] [--warm 1] [--metrics frame,cpu,hooks,fixed]
//        --side name='--cart a.wasc --lang lua ...' --side other='...' [--side third='!any shell command']
//   node tools/rounds.mjs --summary out/x.jsonl [--metrics ...] [--base name]
// A side's text is the arguments of tools/measure.mjs, or, after a `!`, a whole shell command.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes('--' + k) ? argv[argv.indexOf('--' + k) + 1] : d);
const all = (k) => argv.flatMap((a, i) => (a === '--' + k ? [argv[i + 1]] : []));
const metrics = opt('metrics', 'frame,cpu,hooks,fixed').split(',');
const T95 = [12.71, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086];
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

function summary(file, base) {
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.round > 0);
  const sides = [...new Set(rows.map((r) => r.side))];
  base ||= sides[0];
  const of = (side, m) => rows.filter((r) => r.side === side).sort((a, b) => a.round - b.round).map((r) => r.metrics?.[m]);
  for (const m of metrics) {
    const b = of(base, m);
    if (b.some((v) => v == null)) continue;
    console.log(`${m} (ms): ${base} mean ${mean(b).toFixed(4)} median ${med(b).toFixed(4)} over ${b.length} rounds`);
    for (const s of sides.filter((x) => x !== base)) {
      const v = of(s, m);
      if (v.length !== b.length || v.some((x) => x == null)) { console.log(`  ${s}: incomplete`); continue; }
      const d = v.map((x, i) => x - b[i]), md = mean(d), half = d.length > 1 ? (T95[d.length - 2] || 1.96) * sd(d) / Math.sqrt(d.length) : NaN;
      const verdict = md - half > 0 ? 'slower' : md + half < 0 ? 'faster' : 'no difference resolved';
      console.log(`  ${s}: mean ${mean(v).toFixed(4)} median ${med(v).toFixed(4)}; minus ${base}: ${md >= 0 ? '+' : ''}${md.toFixed(4)} ms (${(md / mean(b) * 100).toFixed(2)}%), 95% ${(md - half).toFixed(4)} to ${(md + half).toFixed(4)}, median ${med(d).toFixed(4)}, ${d.filter((x) => x > 0).length}/${d.length} rounds slower: ${verdict}`);
    }
  }
}

if (opt('summary')) { summary(resolve(opt('summary')), opt('base')); process.exit(0); }
const sides = all('side').map((s) => { const i = s.indexOf('='); return { name: s.slice(0, i), text: s.slice(i + 1) }; });
const log = resolve(opt('log')), rounds = +opt('rounds', 8), warm = +opt('warm', 1);
if (sides.length < 2 || !opt('log')) { console.error('usage: rounds.mjs --log <file.jsonl> --side a=<measure args> --side b=<measure args> ...'); process.exit(2); }
mkdirSync(dirname(log), { recursive: true });
const MEASURE = resolve(dirname(fileURLToPath(import.meta.url)), 'measure.mjs');
function run(side, round) {
  const cmd = side.text.startsWith('!') ? side.text.slice(1) : `node ${MEASURE} ${side.text}`;
  const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', maxBuffer: 1 << 26 });
  let j = null;
  for (const l of (r.stdout || '').trim().split('\n').reverse()) { try { const o = JSON.parse(l); if (o && o.metrics) { j = o; break; } } catch { /* not the line */ } }
  if (r.status !== 0 || !j) throw new Error(`${side.name} gave no measurement (exit ${r.status}): ${(r.stderr || '').trim().split('\n').slice(-3).join(' | ')}`);
  appendFileSync(log, JSON.stringify({ side: side.name, round, ...j }) + '\n');
  console.log(`  ${round ? 'round ' + String(round).padStart(2) : 'warm    '} ${side.name}: ${metrics.map((m) => `${m} ${j.metrics[m]}`).join('  ')}${j.noisy ? '  NOISY' : ''}`);
}
for (let w = 0; w < warm; w++) for (const s of sides) run(s, 0);
for (let i = 1; i <= rounds; i++) for (const s of i % 2 ? sides : [...sides].reverse()) run(s, i);
summary(log);
