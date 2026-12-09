// The two hosts the dev loop runs a player cart on, behind one shape:
//
//   const h = await RomdevHost.start({ cart, gpu, seed, session });   // the romdev server (ROMDEV_URL)
//   const h = await NativeHost.start({ cart, gpu, player, headless }); // wasmcart-native's wasmcart-run
//   await h.push([{ name: 'main.lua', data: Buffer }])  -> { ok, reply | error }   files in, every file runs again
//   await h.command('lua_errors')                       -> the cart's reply (parsed JSON), or throws its error
//   await h.shot('out/a.png' | 'out/a.ppm')             -> the frame on screen now
//   await h.step(n)                                     -> romdev: run n frames (native runs by itself)
//   await h.close()
//
// A push is the player's reload protocol (player/main.c): the files go into the bytes debug field
// host.lua.inbox ("cwl1\n", then per file "<name> <bytes>\n" and the bytes, a NUL at the end), then the debug
// request `lua_reload` takes them and runs every file again. A change larger than the inbox goes in parts,
// each taken with `lua_take`.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Romdev } from '../../examples/lanterntrail/tests/lib/romdev.mjs';

const INBOX = 256 * 1024;

/** the files as inbox images, each under the inbox's size */
export function inboxParts(files) {
  const parts = [];
  let cur = [], size = 6;
  for (const f of files) {
    const head = Buffer.from(`${f.name} ${f.data ? f.data.length : -1}\n`);
    const len = head.length + (f.data ? f.data.length : 0);
    if (len + 6 > INBOX) throw new Error(`${f.name} is ${f.data.length} bytes: over what one reload can carry (${INBOX - 100})`);
    if (size + len > INBOX) { parts.push(cur); cur = []; size = 6; }
    cur.push(head, ...(f.data ? [f.data] : []));
    size += len;
  }
  parts.push(cur);
  return parts.map((p) => Buffer.concat([Buffer.from('cwl1\n'), ...p, Buffer.from([0])]));
}

const pushResult = (reply, error) => (error ? { ok: false, error } : { ok: true, reply });

/** the romdev server: the cart advances only when stepped */
export class RomdevHost {
  static async start({ cart, gpu = 'gl', seed = null, session = 'dev' }) {
    const h = new RomdevHost();
    h.r = await Romdev.load({ cart, gpu, seed, label: session });
    h.r.budget = () => ({ calls: 0, limit: 1 }); // a dev session is not a check: no request budget
    h.name = 'romdev';
    h.session = h.r.session;
    return h;
  }
  get frame() { return this.r.frame; }
  step(n = 1) { return this.r.step(n); }
  command(text) { return this.r.command(text); }
  fields() { return this.r.fields(); }
  shot(path) { return this.r.shot(path); }
  close() { return this.r.close(); }
  async push(files) {
    const parts = inboxParts(files);
    try {
      for (let i = 0; i < parts.length; i++) {
        await this.r.call('wasm', { op: 'write', name: 'host.lua.inbox', base64: parts[i].toString('base64') });
        if (i < parts.length - 1) await this.r.command('lua_take');
      }
      return pushResult(await this.r.command('lua_reload'));
    } catch (e) {
      const m = /debug request "lua_(?:reload|take)": ([\s\S]*)$/.exec(e.message);
      if (!m) throw e;
      return pushResult(null, m[1]);
    }
  }
}

/** wasmcart-native: the cart runs by itself (a window, or headless); requests go through its --debug-file */
export class NativeHost {
  static async start({ cart, gpu = 'webgpu', player, headless = false, args = [], env = {}, log = null }) {
    if (!player || !existsSync(player)) throw new Error(`no wasmcart-run at ${player}: pass --player <wasmcart-run> (one with --debug-file: docs/dev-loop.md)`);
    const h = new NativeHost();
    h.name = 'native';
    h.dir = mkdtempSync(join(tmpdir(), 'cwl-dev-'));
    h.requests = join(h.dir, 'requests');
    writeFileSync(h.requests, '');
    h.waiting = []; // { re, resolve, reject }
    h.seq = 0;
    h.log = '';
    const penv = { ...process.env, ...(gpu === 'gl' ? { WASMCART_NO_WGPU: '1' } : {}), ...(headless ? { SDL_VIDEODRIVER: 'offscreen', SDL_AUDIODRIVER: 'dummy' } : {}), ...env };
    h.child = spawn(player, [resolve(cart), '--debug-file', h.requests, ...args], { env: penv, stdio: ['ignore', 'ignore', 'pipe'] });
    let buf = '';
    h.child.stderr.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        h.log += line + '\n';
        if (log) log(line);
        const i = h.waiting.findIndex((w) => w.re.test(line));
        if (i >= 0) h.waiting.splice(i, 1)[0].resolve(line);
      }
    });
    h.exited = new Promise((res) => h.child.on('close', (code) => {
      h.code = code;
      for (const w of h.waiting.splice(0)) w.reject(new Error(`wasmcart-run ended (${code}): ${h.log.slice(-1500)}`));
      res(code);
    }));
    // up when it answers a request
    await h.command('lua_errors', 60000);
    return h;
  }
  wait(re, ms = 20000) {
    return new Promise((resolve, reject) => {
      const w = { re, resolve, reject };
      this.waiting.push(w);
      setTimeout(() => {
        const i = this.waiting.indexOf(w);
        if (i >= 0) { this.waiting.splice(i, 1); reject(new Error(`wasmcart-run: nothing matching ${re} within ${ms} ms: ${this.log.slice(-1500)}`)); }
      }, ms).unref();
    });
  }
  send(lines) { appendFileSync(this.requests, lines.map((l) => l + '\n').join('')); }
  /** one request line and its reply (the player answers them in order, one a frame) */
  async request(text, ms) {
    const got = this.wait(/^wasmcart: debug reply \d+: /, ms);
    this.send([`cmd ${text}`]);
    const line = await got;
    const body = line.replace(/^wasmcart: debug reply \d+: /, '');
    try { return JSON.parse(body); } catch { return body; }
  }
  async command(text, ms) {
    const reply = await this.request(text, ms);
    if (reply && reply.error) throw new Error(`debug request "${text}": ${reply.error}`);
    return reply;
  }
  async step() { /* it runs by itself */ }
  async shot(path) {
    path = resolve(path);
    const got = this.wait(/^wasmcart: (frame \d+ -> |--shot: )/);
    this.send([`shot ${path}`]);
    const line = await got;
    if (!/-> /.test(line)) throw new Error(line);
    return path;
  }
  async fields() {
    const f = join(this.dir, `state-${++this.seq}.json`);
    const got = this.wait(/^wasmcart: debug state /);
    this.send([`dump ${f}`]);
    await got;
    const { readFileSync } = await import('node:fs');
    const all = JSON.parse(readFileSync(f, 'utf8'));
    rmSync(f);
    delete all['host.lua.inbox'];
    return all;
  }
  /** files in and every file again; with shot, the first frame drawn by the new code is saved in the same breath */
  async push(files, { shot = null } = {}) {
    const parts = inboxParts(files);
    const lines = [];
    parts.forEach((p, i) => {
      const f = join(this.dir, `inbox-${++this.seq}`);
      writeFileSync(f, p);
      lines.push(`field host.lua.inbox ${f}`, i < parts.length - 1 ? 'cmd lua_take' : 'cmd lua_reload');
    });
    let reply;
    for (let i = 0; i < parts.length; i++) {
      const got = this.wait(/^wasmcart: debug reply \d+: /);
      if (i === 0) {
        const shown = shot ? this.wait(/^wasmcart: (frame \d+ -> |--shot: )/) : null;
        this.send(shot ? [...lines, `shot ${resolve(shot)}`] : lines);
        this.shown = shown;
      }
      const line = await got;
      const body = line.replace(/^wasmcart: debug reply \d+: /, '');
      try { reply = JSON.parse(body); } catch { reply = body; }
    }
    if (shot) await this.shown;
    return reply && reply.error ? pushResult(null, reply.error) : pushResult(reply);
  }
  async close() {
    this.child.kill('SIGTERM');
    await this.exited;
    rmSync(this.dir, { recursive: true, force: true });
  }
}
