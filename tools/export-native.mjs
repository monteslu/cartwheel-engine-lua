#!/usr/bin/env node
// A packed game as a native program: the cart with wasmcart-native's released player beside it, and a launcher.
// The game runs as it does everywhere else (the same cart, the same Lua with its JIT), in a window, with no
// browser. Plain Node: nothing is compiled, so any target can be made on any machine.
//
//   node tools/export-native.mjs <game.wasc | game dir> [--target <target>[,<target>...] | --target all]
//                                [-o <dir>] [--name <id>] [--zip]
//
//   <game.wasc | game dir>   a cart tools/pack.mjs made, or a game's directory (it is packed --release first)
//   --target                 linux-x86_64 (the default on this machine: its own), linux-aarch64, macos-aarch64,
//                            macos-x86_64, windows-x86_64: the targets wasmcart-native releases a player for
//   -o <dir>                 where the exports go (default: export/ beside the cart): <dir>/<name>-<target>/
//   --zip                    also <dir>/<name>-<target>.zip of each (programs keep their mode in it)
//
// An export is a directory: wasmcart-run (the player; wasmcart-run.exe on Windows), its wgpu/ directory (WebGPU:
// Vulkan on Linux, Metal on macOS, D3D12 on Windows) and the libraries it came with, <name>.wasc, a launcher
// (<name> on Linux, <name>.command on macOS, <name>.bat on Windows) and README.txt. The player is downloaded
// once from wasmcart-native's release (scripts/deps.lock pins it and its SHA-256) into the tools' cache.
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZip, writeZip } from './lib/archive.mjs';
import { findNativePlayer, nativeTarget, nativeTargets, release } from './lib/release.mjs';
import { pack } from './pack.mjs';

/**
 * @param {{ cart: string, targets: string[], out?: string, name?: string, zip?: boolean, say?: (l: string) => void }} o
 * @returns {Promise<{ target: string, dir: string, launcher: string, zip?: string }[]>}
 */
export async function exportNative(o) {
  const say = o.say || (() => {});
  const cart = resolve(o.cart);
  const manifest = JSON.parse(readZip(cart).get('manifest.json')?.data().toString('utf8') || 'null');
  if (!manifest || !readZip(cart).get('cart.wasm')) throw new Error(`${o.cart} is not a cart`);
  const name = o.name || manifest.name;
  const title = manifest.title || name;
  const outRoot = resolve(o.out || join(dirname(cart), 'export'));
  const rel = release();
  const done = [];
  for (const target of o.targets) {
    const player = await findNativePlayer(target, { say });
    const dir = join(outRoot, `${name}-${target}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    cpSync(player.dir, dir, { recursive: true, filter: (src) => basename(src) !== '.sha256' });
    copyFileSync(cart, join(dir, `${name}.wasc`));
    const windows = target.startsWith('windows'), mac = target.startsWith('macos');
    let launcher;
    if (windows) {
      launcher = `${name}.bat`;
      writeFileSync(join(dir, launcher), `@echo off\r\nrem ${title}: the game's cart in the player beside it\r\nstart "" "%~dp0${player.exe}" "%~dp0${name}.wasc" %*\r\n`);
    } else {
      launcher = mac ? `${name}.command` : name;
      writeFileSync(join(dir, launcher), `#!/bin/sh\n# ${title}: the game's cart in the player beside it\nhere="$(cd "$(dirname "$0")" && pwd)"\nexec "$here/${player.exe}" "$here/${name}.wasc" "$@"\n`);
      try { chmodSync(join(dir, launcher), 0o755); chmodSync(join(dir, player.exe), 0o755); } catch { /* a file system without modes */ }
    }
    writeFileSync(join(dir, 'README.txt'), [
      `${title}${manifest.version ? ' ' + manifest.version : ''}`,
      '',
      `Start it with ${launcher}${windows ? '' : mac ? ' (double-click, or run it in a terminal)' : ' (./' + launcher + ')'}.`,
      `Options go through to the player: ${windows ? launcher : './' + launcher} --fullscreen, --res 1920x1080, --fps.`,
      '',
      'What is here:',
      `  ${name}.wasc: the game, a cartwheel cart (cartwheel-engine-lua ${rel.version}, engine ${rel.engine})`,
      `  ${player.exe}: the player, wasmcart-native ${player.version} (https://github.com/wasmcart/wasmcart-native)`,
      '  wgpu/: what the player draws WebGPU carts with; keep it beside the player',
      ...(mac ? ['', 'macOS: the player is not signed. The first time, open it from the context menu (Open), or clear the',
        'download mark with: xattr -dr com.apple.quarantine <this folder>'] : []),
      ...(target.startsWith('linux') ? ['', 'Linux: the player needs the system\'s SDL2 dependencies (X11 or Wayland, ALSA or PulseAudio) and a GPU with',
        'Vulkan, as any desktop has.'] : []),
      '',
    ].join(windows ? '\r\n' : '\n'));
    const made = { target, dir, launcher };
    if (o.zip) {
      const files = [];
      const walk = (d, base) => {
        for (const n of readdirSync(d).sort()) {
          const full = join(d, n), r = base ? `${base}/${n}` : n, st = statSync(full);
          if (st.isDirectory()) walk(full, r);
          else if (st.isFile()) files.push({ name: `${name}-${target}/${r}`, data: readFileSync(full), mode: st.mode & 0o111 || /\.(command)$/.test(n) || n === launcher ? 0o755 : 0o644, store: /\.wasc$/.test(n) });
        }
      };
      walk(dir, '');
      made.zip = `${dir}.zip`;
      writeZip(made.zip, files);
    }
    done.push(made);
  }
  return done;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const VALUED = ['--target', '-o', '--name'];
  const opt = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const positional = argv.filter((a, i) => !a.startsWith('-') && !VALUED.includes(argv[i - 1]));
  if (argv.includes('-h') || argv.includes('--help') || positional.length !== 1) {
    console.error(`usage: node tools/export-native.mjs <game.wasc | game dir> [--target <target>[,...] | all] [-o <dir>] [--name <id>] [--zip]\ntargets: ${nativeTargets().join(', ')}`);
    process.exit(argv.includes('-h') || argv.includes('--help') ? 0 : 2);
  }
  try {
    const say = (l) => console.error(l);
    let cart = positional[0];
    if (existsSync(cart) && statSync(cart).isDirectory()) cart = (await pack({ game: cart, release: true, say })).out;
    const t = opt('--target');
    const targets = !t ? [nativeTarget()] : t === 'all' ? nativeTargets() : t.split(',');
    for (const m of await exportNative({ cart, targets, out: opt('-o'), name: opt('--name'), zip: argv.includes('--zip'), say })) {
      console.log(`exported ${relative(process.cwd(), m.dir) || m.dir} (start it with ${m.launcher})${m.zip ? ` and ${relative(process.cwd(), m.zip)}` : ''}`);
    }
  } catch (e) {
    console.error(`export-native: ${e.message}`);
    process.exit(1);
  }
}
