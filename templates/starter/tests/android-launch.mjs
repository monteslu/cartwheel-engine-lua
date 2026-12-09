#!/usr/bin/env node
// The APK on a running Android device or emulator (adb): installed, launched from the launcher, and 30 s later the
// game's process is still alive, its cart was loaded (wasmcart-native's "imported memory" line) and nothing of the
// game's crashed. A native crash (a "Fatal signal" from libc, debuggerd's tombstone, "has died") or a Java one
// (FATAL EXCEPTION) fails the check with the crash printed: the signal line, the lines that led to it and the
// tombstone's header and backtrace. The whole logcat is saved for the run's artifacts.
//
//   node tests/android-launch.mjs <apk, or a directory holding one> [--wait 30] [--logcat logcat.txt]
//   node tests/android-launch.mjs --check <saved logcat>     only the logcat checks, on a log saved before
//
// CI runs the first form on an emulator (the android-launch job). The second is what the checks of a saved run
// read; the cartwheel-lua repository runs it on a launch that crashed, which must fail.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const project = readFileSync(join(ROOT, 'project.cwproj'), 'utf8');
const appId = /^\s*app_id\s*=\s*"?([^"\s]+)"?/m.exec(project)?.[1];
if (!appId) { console.log('FAIL android launch: project.cwproj names no app_id'); process.exit(1); }

/** what a logcat says about the game: problems found (empty: none) and the lines that show them */
function readLogcat(text, id = appId) {
  const lines = text.split(/\r?\n/);
  const pid = (l) => /^\S+\s+\S+\s+(\d+)\s+\d+\s/.exec(l)?.[1];
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pids = new Set();
  for (const l of lines) {
    const m = new RegExp(`Start proc (\\d+):${esc}[/ ]`).exec(l) || new RegExp(`pid: (\\d+), tid: \\d+, name: .*>>> ${esc} <<<`).exec(l);
    if (m) pids.add(m[1]);
  }
  const ours = (l) => pids.has(pid(l));
  const problems = [], shown = [];
  const show = (from, to) => { for (let i = Math.max(0, from); i < Math.min(lines.length, to); i++) if (!shown.includes(i)) shown.push(i); };
  lines.forEach((l, i) => {
    const sig = /Fatal signal \d+ \(\w+\).* pid (\d+)/.exec(l);
    if (sig && (pids.has(sig[1]) || ours(l))) {
      problems.push(`native crash: ${l.replace(/^.*?Fatal signal/, 'Fatal signal')}`);
      // what the process said just before (a translator's "Undefined instruction", an abort message)
      const before = [];
      for (let j = i - 1; j >= 0 && before.length < 6 && i - j < 40; j--) if (pid(lines[j]) === sig[1] && /\s[EFW]\s/.test(lines[j])) before.unshift(j);
      before.forEach((j) => show(j, j + 1));
      show(i, i + 1);
    }
    if (new RegExp(`Process ${esc} \\(pid \\d+\\) has died`).test(l)) problems.push(`the game's process died: ${l.replace(/^.*?Process/, 'Process')}`), show(i, i + 1);
    if (/E AndroidRuntime: FATAL EXCEPTION/.test(l) && lines.slice(i, i + 3).some((n) => n.includes(`Process: ${id}`))) {
      problems.push('Java crash (FATAL EXCEPTION)');
      let j = i; while (j < lines.length && j < i + 40 && /AndroidRuntime/.test(lines[j])) j++;
      show(i, j);
    }
  });
  // debuggerd's tombstone of the game: header, signal, abort message and backtrace (registers left out)
  const tomb = lines.findIndex((l) => new RegExp(`F DEBUG\\s*:.*>>> ${esc} <<<`).test(l));
  if (tomb >= 0) {
    if (!problems.some((p) => p.startsWith('native crash'))) problems.push(`native crash: ${lines[tomb].replace(/^.*?F DEBUG\s*:\s*/, '')}`);
    const dpid = pid(lines[tomb]);
    let start = tomb; while (start > 0 && pid(lines[start - 1]) === dpid && /F DEBUG/.test(lines[start - 1]) && !/\*\*\* \*\*\*/.test(lines[start])) start--;
    for (let j = start, n = 0; j < lines.length && n < 60; j++) {
      if (pid(lines[j]) !== dpid || !/F DEBUG/.test(lines[j])) { if (j > tomb + 5) break; continue; }
      if (/^\S+\s+\S+\s+\d+\s+\d+ F DEBUG\s*:\s+(r\w+|x\d+|lr|sp|pc|e\w\w|[re]?flags)\s+[0-9a-f]{8}/.test(lines[j])) continue;
      show(j, j + 1); n++;
    }
  }
  if (!lines.some((l) => ours(l) && /wasmcart: imported memory /.test(l))) problems.push(`no "wasmcart: imported memory" line from ${id}: its cart never loaded`);
  return { problems, pids: [...pids], excerpt: shown.sort((a, b) => a - b).map((i) => lines[i]) };
}

function report(log, alive, wait = 30) {
  const { problems, pids, excerpt } = readLogcat(log);
  if (alive === false) problems.push(`${appId} is not running ${wait} s after its launch`);
  const ours = log.split(/\r?\n/).filter((l) => / wasmcart\s*:/.test(l) && pids.some((p) => l.includes(` ${p} `)));
  if (ours.length) console.log(`the player's log (${ours.length} lines, the last 20):\n${ours.slice(-20).join('\n')}`);
  if (!problems.length) { console.log(`ok   android launch: ${appId} loaded its cart, is still running, no crash`); return 0; }
  for (const p of problems) console.log(`FAIL android launch: ${p}`);
  if (excerpt.length) console.log(`--- the crash, from logcat ---\n${excerpt.join('\n')}\n---`);
  return 1;
}

if (argv.includes('--check')) {
  const f = opt('--check');
  if (!f || !existsSync(f)) { console.log(`FAIL android launch: no logcat at ${f}`); process.exit(1); }
  process.exit(report(readFileSync(f, 'utf8')));
}

const adb = (args, o = {}) => {
  const r = spawnSync('adb', args, { encoding: 'utf8', maxBuffer: 1 << 28, ...o });
  if (r.error) throw new Error(`adb ${args.join(' ')}: ${r.error.message}`);
  return r;
};
let apk = resolve(argv.find((a, i) => !a.startsWith('-') && !['--wait', '--logcat'].includes(argv[i - 1])) || join(ROOT, 'out', 'release'));
if (existsSync(apk) && statSync(apk).isDirectory()) {
  const found = readdirSync(apk).filter((f) => f.endsWith('.apk'));
  if (found.length !== 1) { console.log(`FAIL android launch: ${found.length} APKs in ${apk} (one is wanted)`); process.exit(1); }
  apk = join(apk, found[0]);
}
const wait = Number(opt('--wait', 30)), out = opt('--logcat', 'logcat.txt');
const step = (what, args) => { const r = adb(args); if (r.status !== 0) { console.log(`FAIL android launch: ${what}: ${(r.stdout + r.stderr).trim()}`); process.exit(1); } return r.stdout; };
step('install', ['install', '-r', apk]);
step('clear logcat', ['logcat', '-c']);
step('launch', ['shell', 'monkey', '-p', appId, '-c', 'android.intent.category.LAUNCHER', '1']);
await new Promise((r) => setTimeout(r, wait * 1000));
const alive = adb(['shell', 'pidof', appId]).status === 0;
const log = step('read logcat', ['logcat', '-d', '-b', 'main,system,crash']);
writeFileSync(out, log);
process.exit(report(log, alive, wait));
