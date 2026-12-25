// A download of the hub's SETTINGS (vendors and their docs, pricing, feed names, alert settings) as a .tar.gz.
// It never includes passwords or keys (.env, api-keys.json) or the stock itself (snapshots): those are protected separately.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAX_TOTAL = 200_000_000;
const octal = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
function block(name, size, mtime, type = '0', prefix = '') {
  const b = Buffer.alloc(512);
  b.write(name, 0, 100); b.write('0000644\0', 100); b.write('0000000\0', 108); b.write('0000000\0', 116); b.write(octal(size, 12), 124); b.write(octal(Math.floor(mtime / 1000), 12), 136);
  b.write('        ', 148); b.write(type, 156); b.write('ustar\0', 257); b.write('00', 263); b.write(prefix, 345, 155);
  let sum = 0; for (const x of b) sum += x;
  b.write(octal(sum, 7), 148); b[155] = 0x20;
  return b;
}
const pad = (n) => Buffer.alloc((512 - (n % 512)) % 512);
/** The blocks for one file. A name that fits the classic format (100 bytes, or 155 + 100 split at a '/') is written plainly; any other name goes in a POSIX "pax" extended header, which tar, GNU tar and Python all read. */
function entry(name, content, mtime) {
  let prefix = '', short = name, ok = Buffer.byteLength(name) <= 100 && !/[^\x00-\x7f]/.test(name);
  if (!ok) {
    let i = name.lastIndexOf('/');
    while (i > 0 && Buffer.byteLength(name.slice(0, i)) > 155) i = name.lastIndexOf('/', i - 1);
    if (i > 0 && Buffer.byteLength(name.slice(i + 1)) <= 100 && !/[^\x00-\x7f]/.test(name)) { prefix = name.slice(0, i); short = name.slice(i + 1); ok = true; }
  }
  const parts = [];
  if (!ok) {
    const body = ` path=${name}\n`; let len = Buffer.byteLength(body) + 1; // the record starts with its own length, in digits
    while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
    const rec = Buffer.from(`${len}${body}`);
    parts.push(block('PaxHeader', rec.length, mtime, 'x'), rec, pad(rec.length));
    short = name.replace(/[^\x20-\x7e]/g, '_').slice(-99); // a stand-in for old readers; the real path is in the pax header
  }
  parts.push(block(short, content.length, mtime, '0', prefix), content, pad(content.length));
  return parts;
}
function* walk(dir, rel = '', skipped = []) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.name.startsWith('_') && rel === '') continue; // the archive folder of removed vendors
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) yield* walk(path.join(dir, e.name), r, skipped);
    else if (e.isFile()) yield r;
    else skipped.push(`${r} (not a regular file or folder - links are not followed)`);
  }
}
/** Returns { buffer, files, skipped }. */
export function makeBackup({ suppliersDir, dataDir, now = () => Date.now() }) {
  const parts = []; let files = 0, total = 0; const skipped = [];
  const add = (name, content, mtime) => {
    total += content.length; if (total > MAX_TOTAL) throw new Error('The settings are larger than 200 MB - something is wrong');
    parts.push(...entry(name, content, mtime)); files++;
  };
  for (const r of walk(suppliersDir, '', skipped)) { const f = path.join(suppliersDir, r); add(`suppliers/${r}`, fs.readFileSync(f), fs.statSync(f).mtimeMs); }
  for (const name of ['pricing.json', 'fx.json', 'feed.json', 'monitor.json']) { const f = path.join(dataDir, name); try { add(name, fs.readFileSync(f), fs.statSync(f).mtimeMs); } catch { /* not created yet */ } }
  const readme = Buffer.from(`Diacrown Stock Hub settings backup, ${new Date(now()).toISOString()}\n${skipped.length ? `\nWARNING - ${skipped.length} item(s) could NOT be included (name too long for the archive format, or a link):\n${skipped.map((x) => `  - ${x}`).join('\n')}\nCopy those by hand.\n` : ''}\nContains: suppliers/ (each vendor's supplier.json, API.md and source documents), pricing.json, feed.json, monitor.json.\nDoes NOT contain: vendor logins and keys (.env), API keys (api-keys.json) or the stock itself. Keep those backed up separately (the server's daily backup script does).\n\nTo restore: stop the hub, copy suppliers/ into the hub's suppliers folder and the .json files into its data folder, start the hub.\n`);
  add('README.txt', readme, now());
  parts.push(Buffer.alloc(1024));
  return { buffer: zlib.gzipSync(Buffer.concat(parts)), files, skipped };
}
