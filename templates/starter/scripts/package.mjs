#!/usr/bin/env node
// Package the game for a release, as CI does: the release cart once (build/release/<app>.wasc: the optimized
// player, the Lua as bytecode), then each target's files into out/release/, named <app>-<version>-<target>.
//
//   node scripts/package.mjs <target>[,<target>...] | all [version]
//
//   targets: wasc, linux-x64, linux-arm64, windows-x64, macos-arm64, macos-x64, android-arm64
//   version: default `version` in project.cwproj
//
// Every desktop target is made on any machine (nothing is compiled: the cart goes beside wasmcart-native's released
// player). macOS packages are signed ad hoc only when made on a Mac (CI makes them there); an AppImage needs
// mksquashfs; the APK needs the Android SDK's build tools and a JDK (ANDROID_HOME).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolsDir } from './cwl.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = ['wasc', 'linux-x64', 'linux-arm64', 'windows-x64', 'macos-arm64', 'macos-x64', 'android-arm64'];
const [what, verArg] = process.argv.slice(2);
if (!what) { console.error(`usage: node scripts/package.mjs <target>[,...] | all [version]\ntargets: ${TARGETS.join(', ')}`); process.exit(2); }
const targets = what === 'all' ? TARGETS : what.split(',');
for (const t of targets) if (!TARGETS.includes(t)) { console.error(`no target ${t}: ${TARGETS.join(', ')}`); process.exit(2); }
const project = readFileSync(join(ROOT, 'project.cwproj'), 'utf8');
const app = /^\s*app\s*=\s*(\S+)/m.exec(project)?.[1];
const version = verArg || /^\s*version\s*=\s*(\S+)/m.exec(project)?.[1] || '0.1.0';
if (!app) { console.error('project.cwproj sets no app'); process.exit(1); }

const tools = join(await toolsDir(), 'tools');
const node = (script, args) => {
  const r = spawnSync(process.execPath, [join(tools, script), ...args], { stdio: 'inherit', cwd: ROOT });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
const cart = join(ROOT, 'build', 'release', `${app}.wasc`);
if (!existsSync(cart) || process.env.CWL_REPACK !== '0') node('pack.mjs', [ROOT, '--release', '--version', version, '-o', cart]);
node('export-native.mjs', [cart, '--release', '--target', targets.join(','), '--project', ROOT, '--version', version,
  '-o', join(ROOT, 'out', 'release'), ...(process.env.CWL_SIGN ? ['--sign', process.env.CWL_SIGN] : [])]);
