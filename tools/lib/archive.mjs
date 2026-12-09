// Archives in plain Node, so the tools need nothing but Node on any OS: a .wasc (a ZIP) read and written,
// .zip and .tar.gz archives unpacked.
//
//   readZip(file | Buffer) -> { entries: [{ name, method, crc, csize, size, raw(), data() }], get(name) }
//   writeZip(file, entries)       entries: { name, data } | { name, raw, method, crc, size } (a raw entry is copied
//                                 as it is, without inflating and deflating again), optionally store: true and
//                                 mode (0o755 for a program: unzip on Linux and macOS restores it)
//   untar(buffer of a .tar.gz, dir, { strip, filter })   -> the paths written
//   unzip(buffer of a .zip, dir, { strip, filter })      -> the paths written
//   writeTarGz(file, entries)     entries: { name, data, mode }: a .tar.gz, the same bytes for the same files
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { crc32, deflateRawSync, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';

/** a ZIP's entries from its central directory */
export function readZip(src) {
  const buf = Buffer.isBuffer(src) ? src : readFileSync(src);
  const what = Buffer.isBuffer(src) ? 'the archive' : src;
  const min = Math.max(0, buf.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error(`${what} is not a ZIP archive (no end of central directory record)`);
  const count = buf.readUInt16LE(eocd + 10), cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new Error(`${what} is a ZIP64 archive, which these tools do not read`);
  const entries = [];
  for (let p = cdOff, i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`${what}: a damaged central directory`);
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const mode = buf.readUInt32LE(p + 38) >>> 16, offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const raw = () => {
      const n = buf.readUInt16LE(offset + 26), x = buf.readUInt16LE(offset + 28);
      return buf.subarray(offset + 30 + n + x, offset + 30 + n + x + csize);
    };
    const data = () => {
      if (method === 0) return Buffer.from(raw());
      if (method === 8) return inflateRawSync(raw());
      throw new Error(`${what}: ${name} is compressed with method ${method}, which these tools do not read`);
    };
    entries.push({ name, method, crc, csize, size, mode, raw, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, get: (name) => entries.find((e) => e.name === name) || null };
}

// MS-DOS date and time of a ZIP entry. Every entry gets the same one (1980-01-01 00:00), so the same input gives
// the same archive on every machine, whenever it is packed.
const DOS_TIME = 0, DOS_DATE = (1 << 5) | 1;

/** write a ZIP: the entries in the order given, to a temporary file renamed over `file` (a host that has the old
 *  archive open keeps reading it) */
export function writeZip(file, entries) {
  const tmp = `${file}.tmp-${process.pid}`;
  mkdirSync(dirname(file), { recursive: true });
  const fd = openSync(tmp, 'w');
  const central = [];
  let pos = 0;
  const put = (b) => { writeSync(fd, b); pos += b.length; };
  try {
    for (const e of entries) {
      let method, crc, size, body;
      if (e.raw) ({ method, crc, size } = e), body = e.raw;
      else {
        const data = e.data;
        crc = crc32(data), size = data.length;
        const packed = e.store || !size ? null : deflateRawSync(data, { level: 6 });
        if (packed && packed.length < size) method = 8, body = packed;
        else method = 0, body = data;
      }
      if (size >= 0xffffffff || body.length >= 0xffffffff || pos >= 0xffffffff) throw new Error(`${e.name}: over 4 GiB, which a .wasc cannot hold`);
      const name = Buffer.from(e.name, 'utf8');
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(1 << 11, 6); // the name is UTF-8
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(DOS_TIME, 10);
      local.writeUInt16LE(DOS_DATE, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(body.length, 18);
      local.writeUInt32LE(size, 22);
      local.writeUInt16LE(name.length, 26);
      const rec = Buffer.alloc(46);
      rec.writeUInt32LE(0x02014b50, 0);
      rec.writeUInt16LE((3 << 8) | 20, 4); // made on Unix: the mode below is read
      rec.writeUInt16LE(20, 6);
      rec.writeUInt16LE(1 << 11, 8);
      rec.writeUInt16LE(method, 10);
      rec.writeUInt16LE(DOS_TIME, 12);
      rec.writeUInt16LE(DOS_DATE, 14);
      rec.writeUInt32LE(crc, 16);
      rec.writeUInt32LE(body.length, 20);
      rec.writeUInt32LE(size, 24);
      rec.writeUInt16LE(name.length, 28);
      rec.writeUInt32LE(((0o100000 | (e.mode || 0o644)) << 16) >>> 0, 38);
      rec.writeUInt32LE(pos, 42);
      central.push(rec, name);
      put(local); put(name); put(body);
    }
    if (entries.length >= 0xffff) throw new Error('over 65534 files, which a .wasc cannot hold');
    const cdStart = pos;
    for (const b of central) put(b);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(pos - cdStart, 12);
    end.writeUInt32LE(cdStart, 16);
    put(end);
  } finally { closeSync(fd); }
  renameSync(tmp, file);
}

const safe = (p) => p && !p.startsWith('/') && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes('..');
/** the path an archive member is written to under dir, or null (stripped away, filtered out, or not safe) */
function target(dir, name, strip, filter) {
  const parts = name.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.').slice(strip);
  const rel = parts.join('/');
  if (!rel || !safe(rel) || (filter && !filter(rel))) return null;
  return { rel, full: join(dir, ...parts) };
}
function writeMember(full, data, mode) {
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
  if (mode & 0o111) { try { chmodSync(full, 0o755); } catch { /* a file system without modes */ } }
}

/** unpack a .tar.gz (ustar, with GNU and pax long names): regular files, directories and links */
export function untar(gz, dir, { strip = 0, filter = null } = {}) {
  const buf = gunzipSync(gz), written = [];
  let longName = null;
  for (let p = 0; p + 512 <= buf.length;) {
    const h = buf.subarray(p, p + 512);
    if (h.every((b) => b === 0)) break;
    const str = (o, n) => { const s = h.subarray(o, o + n); const z = s.indexOf(0); return s.toString('utf8', 0, z < 0 ? n : z); };
    const size = h[124] & 0x80 ? Number(h.readBigUInt64BE(128)) : parseInt(str(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48), mode = parseInt(str(100, 8).trim() || '0', 8);
    const body = buf.subarray(p + 512, p + 512 + size);
    p += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = body.toString('utf8').replace(/\0+$/, ''); continue; }
    if (type === 'x') {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
      if (m) longName = m[1];
      continue;
    }
    if (type === 'g') continue;
    const prefix = str(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    longName = null;
    const t = target(dir, name, strip, filter);
    if (!t) continue;
    if (type === '5') mkdirSync(t.full, { recursive: true });
    else if (type === '0' || type === '7') { writeMember(t.full, body, mode); written.push(t.rel); }
    else if (type === '2') {
      const to = str(157, 100);
      if (!safe(to)) continue; // a link out of the tree is not followed
      mkdirSync(dirname(t.full), { recursive: true });
      try { symlinkSync(to, t.full); written.push(t.rel); } catch { /* a system without links: the file it names is unpacked too */ }
    }
  }
  return written;
}

/** unpack a .zip */
export function unzip(zip, dir, { strip = 0, filter = null } = {}) {
  const written = [];
  for (const e of readZip(zip).entries) {
    const t = target(dir, e.name, strip, filter);
    if (!t) continue;
    if (e.name.endsWith('/')) { mkdirSync(t.full, { recursive: true }); continue; }
    writeMember(t.full, e.data(), e.mode || (/\.(exe|dll|node)$/i.test(e.name) ? 0o755 : 0o644));
    written.push(t.rel);
  }
  return written;
}

/**
 * write a .tar.gz (ustar): entries [{ name, data, mode }] (mode 0o755 for a program), in the order given, with a
 * fixed time and owner, so the same files give the same archive
 */
export function writeTarGz(file, entries) {
  const blocks = [];
  for (const e of entries) {
    let name = e.name, prefix = '';
    if (Buffer.byteLength(name) > 100) {
      let at = -1;
      for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
        if (Buffer.byteLength(name.slice(0, i)) <= 155 && Buffer.byteLength(name.slice(i + 1)) <= 100) { at = i; break; }
      }
      if (at < 0) throw new Error(`${name}: too long a path for a tar archive`);
      prefix = name.slice(0, at), name = name.slice(at + 1);
    }
    const h = Buffer.alloc(512);
    const put = (s, o, n) => h.write(s, o, n, 'utf8');
    const oct = (v, o, n) => put(v.toString(8).padStart(n - 1, '0') + '\0', o, n);
    put(name, 0, 100);
    oct(e.mode || 0o644, 100, 8);
    oct(0, 108, 8); oct(0, 116, 8);
    oct(e.data.length, 124, 12);
    oct(1700000000, 136, 12);
    h.fill(0x20, 148, 156);
    h[156] = 0x30;
    put('ustar\0', 257, 6); put('00', 263, 2);
    put(prefix, 345, 155);
    let sum = 0;
    for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(h, e.data, Buffer.alloc((512 - (e.data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, gzipSync(Buffer.concat(blocks), { level: 9 }));
}
