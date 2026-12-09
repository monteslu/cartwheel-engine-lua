#!/usr/bin/env node
// Files against a sha256sum list: `node scripts/check-sums.mjs <list> <dir>` exits 1 when a file under <dir> is not
// the one the list names. The CI's pack job holds the carts packed on macOS and Windows to the Linux build's.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const [list, dir] = process.argv.slice(2);
if (!list || !dir) { console.error('usage: node scripts/check-sums.mjs <sha256sum list> <dir>'); process.exit(2); }
let bad = 0;
for (const line of readFileSync(list, 'utf8').split(/\r?\n/).filter((l) => l.trim())) {
  const [want, name] = line.trim().split(/\s+/);
  let got;
  try { got = createHash('sha256').update(readFileSync(join(dir, name.replace(/^\*/, '')))).digest('hex'); } catch (e) { got = `unreadable (${e.code})`; }
  console.log(`${got === want ? 'ok  ' : 'FAIL'} ${name}: ${got}${got === want ? '' : `, not ${want}`}`);
  if (got !== want) bad++;
}
process.exit(bad ? 1 : 0);
