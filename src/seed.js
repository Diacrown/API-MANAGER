// Container start-up: put the vendors that ship with the image into the data folder.
//  - A vendor is copied in ONCE. One you changed, removed (archived) or replaced is never put back, and vendors added in later versions appear.
//  - A shipped vendor may carry a "seed-revision.txt" (a whole number). When the image has a higher number than the one applied here AND the vendor has
//    never gone live (status "unverified"), its settings file and notes are replaced by the shipped ones, so a corrected set-up reaches a vendor that is
//    still being set up without anyone copying files by hand. A vendor that is live, paused or retired is never touched. The old file is kept beside it
//    (supplier.json.before-rev<N>, API.md.before-rev<N>), and the pricing, currency, refresh schedule and field mapping you set on it are carried over.
//    Logins live in .env and are never touched.
// Usage: node src/seed.js <shipped suppliers dir> <data dir>
import fs from 'node:fs';
import path from 'node:path';

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean); } catch { return []; } };
const readRev = (dir) => { try { const n = Number.parseInt(fs.readFileSync(path.join(dir, 'seed-revision.txt'), 'utf8').trim(), 10); return Number.isInteger(n) && n > 0 ? n : 0; } catch { return 0; } };
const KEEP = ['pricing', 'currency', 'schedule']; // what the owner may have set on a vendor that is still being set up (these are not part of the fix)
const KEEP_IF_ABSENT = ['rateLimit']; // kept only when the shipped file does not state one
const uniq = (file) => { if (!fs.existsSync(file)) return file; for (let i = 2; ; i++) if (!fs.existsSync(`${file}.${i}`)) return `${file}.${i}`; }; // never overwrite an earlier backup

export function seed(shippedDir, dataDir, log = console.log) {
  const suppliers = path.join(dataDir, 'suppliers');
  fs.mkdirSync(suppliers, { recursive: true });
  const seededFile = path.join(dataDir, '.seeded-vendors'), revFile = path.join(dataDir, '.seeded-revisions');
  const seeded = new Set(readLines(seededFile));
  const applied = new Map(readLines(revFile).map((l) => { const [n, r] = l.split(/\s+/); return [n, Number.parseInt(r, 10) || 0]; }));
  for (const d of fs.readdirSync(suppliers)) if (d.startsWith('_seeding-')) fs.rmSync(path.join(suppliers, d), { recursive: true, force: true }); // a copy that was interrupted last time
  const result = { copied: [], updated: [], skipped: [] };
  const archived = (name) => fs.existsSync(path.join(suppliers, '_archive')) && fs.readdirSync(path.join(suppliers, '_archive')).some((d) => d.startsWith(`${name}-`) && /^\d+$/.test(d.slice(name.length + 1))); // the console names them <id>-<time in ms>

  for (const d of fs.readdirSync(shippedDir, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('_') || d.name.startsWith('.')) continue;
    const name = d.name, from = path.join(shippedDir, name), to = path.join(suppliers, name), rev = readRev(from);
    try {
      if (!seeded.has(name)) { // first time this vendor is seen on this server
        if (!fs.existsSync(to) && !archived(name)) { const tmp = path.join(suppliers, `_seeding-${name}`); fs.rmSync(tmp, { recursive: true, force: true }); fs.cpSync(from, tmp, { recursive: true }); fs.renameSync(tmp, to); result.copied.push(name); } // all or nothing: the hub ignores folders starting with _
        fs.appendFileSync(seededFile, `${name}\n`); seeded.add(name);
        if (rev) { fs.appendFileSync(revFile, `${name} ${rev}\n`); applied.set(name, rev); }
        continue;
      }
      const have = applied.get(name) ?? 0;
      if (rev <= have) continue;
      const cur = readJson(path.join(to, 'supplier.json')), next = readJson(path.join(from, 'supplier.json'));
      if (cur && next && cur.status === 'unverified') {
        for (const k of KEEP) if (cur[k] !== undefined) next[k] = cur[k];
        for (const k of KEEP_IF_ABSENT) if (cur[k] !== undefined && next[k] === undefined) next[k] = cur[k];
        if (cur.fieldMap && Object.keys(cur.fieldMap).length && !(next.fieldMap && Object.keys(next.fieldMap).length)) next.fieldMap = cur.fieldMap;
        const tmp = path.join(to, `supplier.json.${process.pid}.tmp`);
        fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`); // everything that can fail comes before the swap below
        fs.copyFileSync(path.join(to, 'supplier.json'), uniq(path.join(to, `supplier.json.before-rev${rev}`)));
        if (fs.existsSync(path.join(from, 'API.md'))) {
          if (fs.existsSync(path.join(to, 'API.md'))) fs.copyFileSync(path.join(to, 'API.md'), uniq(path.join(to, `API.md.before-rev${rev}`)));
          fs.copyFileSync(path.join(from, 'API.md'), path.join(to, 'API.md'));
        }
        fs.appendFileSync(revFile, `${name} ${rev}\n`); applied.set(name, rev); // decided: recorded before the swap, so a failure here is retried and a failure after it is not repeated
        fs.renameSync(tmp, path.join(to, 'supplier.json'));
        result.updated.push(name);
        continue;
      } else result.skipped.push(name); // live, paused, retired, missing or unreadable: left exactly as it is
      fs.appendFileSync(revFile, `${name} ${rev}\n`); applied.set(name, rev); // never decide twice for the same revision
    } catch (e) { log(`seed: ${name}: ${e.message}`); try { fs.rmSync(path.join(to, `supplier.json.${process.pid}.tmp`), { force: true }); } catch { /* nothing to clean */ } } // one bad vendor must not stop the others or the hub
  }
  for (const n of result.copied) log(`seed: added vendor ${n}`);
  for (const n of result.updated) log(`seed: updated the settings of ${n} (it has not gone live yet; the old files are kept as *.before-rev*)`);
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const [shipped, data] = process.argv.slice(2);
  if (!shipped || !data) { console.error('Usage: node src/seed.js <shipped suppliers dir> <data dir>'); process.exit(2); }
  try { seed(shipped, data); } catch (e) { console.error(`seed: ${e.message}`); process.exit(1); }
}
