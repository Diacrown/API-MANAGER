import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { seed } from '../src/seed.js';
import { createHub } from '../src/hub.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
const quiet = () => {};
const put = (dir, name, cfg, { rev, doc = 'doc' } = {}) => {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, name, 'supplier.json'), JSON.stringify(cfg)); fs.writeFileSync(path.join(dir, name, 'API.md'), doc);
  if (rev !== undefined) fs.writeFileSync(path.join(dir, name, 'seed-revision.txt'), `${rev}\n`);
};
const get = (data, name) => JSON.parse(fs.readFileSync(path.join(data, 'suppliers', name, 'supplier.json'), 'utf8'));
const OLD = { id: 'v', status: 'unverified', soap: { operation: 'Wrong' } }, NEW = { id: 'v', status: 'unverified', soap: { operation: 'Right' } };

test('first start: every shipped vendor is copied once; archived and removed vendors are not put back', () => {
  const shipped = tmp(), data = tmp();
  put(shipped, 'a', NEW, { rev: 1 }); put(shipped, 'b', NEW); put(shipped, 'c', NEW); put(shipped, 'd', NEW); fs.mkdirSync(path.join(shipped, '_hidden')); put(shipped, '_hidden', NEW);
  fs.mkdirSync(path.join(data, 'suppliers', '_archive', 'c-20261201'), { recursive: true }); // c was archived by the owner
  const r1 = seed(shipped, data, quiet);
  assert.deepEqual(r1.copied.sort(), ['a', 'b', 'd']);
  assert.ok(!fs.existsSync(path.join(data, 'suppliers', 'c')) && !fs.existsSync(path.join(data, 'suppliers', '_hidden')));
  fs.rmSync(path.join(data, 'suppliers', 'd'), { recursive: true }); // the owner removes d
  const r2 = seed(shipped, data, quiet);
  assert.deepEqual(r2, { copied: [], updated: [], skipped: [] }, 'nothing is put back');
  assert.ok(!fs.existsSync(path.join(data, 'suppliers', 'd')));
});

test('a vendor that has never gone live gets the corrected settings once: backup kept, markup and currency carried over, notes replaced, a later edit is not overwritten', () => {
  const shipped = tmp(), data = tmp();
  put(shipped, 'v', OLD); seed(shipped, data, quiet); // an older image put the wrong file there
  const mine = { ...get(data, 'v'), pricing: { mode: 'custom', markup: { type: 'percent', value: 7 } }, currency: 'INR', schedule: { everyMinutes: 60 }, rateLimit: { minIntervalSeconds: 30 }, fieldMap: { Col: 'carat' }, noteOnlyHere: 'x' };
  fs.writeFileSync(path.join(data, 'suppliers', 'v', 'supplier.json'), JSON.stringify(mine));
  fs.writeFileSync(path.join(data, 'suppliers', 'v', 'API.md'), 'my own notes');
  put(shipped, 'v', NEW, { rev: 1, doc: 'new notes' }); // the new image carries the fix
  const r = seed(shipped, data, quiet);
  assert.deepEqual(r.updated, ['v']);
  const now = get(data, 'v');
  assert.equal(now.soap.operation, 'Right'); assert.deepEqual(now.pricing, { mode: 'custom', markup: { type: 'percent', value: 7 } }); assert.equal(now.currency, 'INR'); assert.deepEqual(now.schedule, { everyMinutes: 60 }); assert.deepEqual(now.rateLimit, { minIntervalSeconds: 30 }); assert.deepEqual(now.fieldMap, { Col: 'carat' }); assert.equal(now.noteOnlyHere, undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'suppliers', 'v', 'supplier.json.before-rev1'), 'utf8')).soap.operation, 'Wrong', 'the old file is kept');
  assert.equal(fs.readFileSync(path.join(data, 'suppliers', 'v', 'API.md'), 'utf8'), 'new notes');
  assert.equal(fs.readFileSync(path.join(data, 'suppliers', 'v', 'API.md.before-rev1'), 'utf8'), 'my own notes', 'the owner\'s notes are kept too');
  // the owner edits it again in the console, then the container restarts: that edit must survive
  fs.writeFileSync(path.join(data, 'suppliers', 'v', 'supplier.json'), JSON.stringify({ ...now, soap: { operation: 'Edited' } }));
  assert.deepEqual(seed(shipped, data, quiet), { copied: [], updated: [], skipped: [] });
  assert.equal(get(data, 'v').soap.operation, 'Edited');
  // a still higher revision applies again
  put(shipped, 'v', { ...NEW, soap: { operation: 'Right2' } }, { rev: 2 });
  assert.deepEqual(seed(shipped, data, quiet).updated, ['v']); assert.equal(get(data, 'v').soap.operation, 'Right2');
});

test('a vendor that is live, paused or retired is never replaced, and is not decided twice for the same revision', () => {
  for (const status of ['live', 'paused', 'retired']) {
    const shipped = tmp(), data = tmp();
    put(shipped, 'v', OLD); seed(shipped, data, quiet);
    fs.writeFileSync(path.join(data, 'suppliers', 'v', 'supplier.json'), JSON.stringify({ ...OLD, status, soap: { operation: 'Mine' } }));
    put(shipped, 'v', NEW, { rev: 1 });
    assert.deepEqual(seed(shipped, data, quiet), { copied: [], updated: [], skipped: ['v'] }, status);
    assert.equal(get(data, 'v').soap.operation, 'Mine');
    assert.ok(!fs.existsSync(path.join(data, 'suppliers', 'v', 'supplier.json.before-rev1')));
    // it later goes back to unverified: the same revision must not be applied now
    fs.writeFileSync(path.join(data, 'suppliers', 'v', 'supplier.json'), JSON.stringify({ ...OLD, status: 'unverified', soap: { operation: 'Mine' } }));
    assert.deepEqual(seed(shipped, data, quiet), { copied: [], updated: [], skipped: [] }); assert.equal(get(data, 'v').soap.operation, 'Mine');
  }
});

test('one damaged vendor cannot stop the others; a damaged data file is left alone', () => {
  const shipped = tmp(), data = tmp();
  put(shipped, 'a', OLD); put(shipped, 'b', OLD); seed(shipped, data, quiet);
  fs.writeFileSync(path.join(data, 'suppliers', 'a', 'supplier.json'), '{not json');
  put(shipped, 'a', NEW, { rev: 1 }); put(shipped, 'b', NEW, { rev: 1 });
  const r = seed(shipped, data, quiet);
  assert.deepEqual(r.updated, ['b']); assert.deepEqual(r.skipped, ['a']);
  assert.equal(fs.readFileSync(path.join(data, 'suppliers', 'a', 'supplier.json'), 'utf8'), '{not json');
  assert.ok(!fs.readdirSync(path.join(data, 'suppliers', 'b')).some((f) => f.endsWith('.tmp')));
});

test('the real shipped vendors: all copied into an empty data folder, load cleanly, and the ones that carry a fix are replaced on a server that has the old file', () => {
  const data = tmp(), shipped = path.join(ROOT, 'suppliers');
  const r = seed(shipped, data, quiet);
  const names = fs.readdirSync(shipped, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('_')).map((d) => d.name);
  assert.deepEqual(r.copied.sort(), names.sort());
  const hub = createHub({ suppliersDir: path.join(data, 'suppliers'), snapshotDir: path.join(data, 'snap'), envFile: path.join(data, '.env'), env: {} });
  assert.deepEqual(hub.problems(), []);
  // simulate the server of 29 Dec: Shree Ramdoot has the wrong operation, was seeded before revisions existed
  const f = path.join(data, 'suppliers', 'shree-ramdoot', 'supplier.json'); const old = JSON.parse(fs.readFileSync(f, 'utf8'));
  old.soap.operation = 'GetSearchDiamondWithoutPrameters_JSON'; fs.writeFileSync(f, JSON.stringify(old));
  fs.rmSync(path.join(data, '.seeded-revisions'));
  const r2 = seed(shipped, data, quiet);
  assert.ok(r2.updated.includes('shree-ramdoot'), JSON.stringify(r2));
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).soap.operation, 'GetSearchDiamond_JSON');
});

test('command line: usage error is exit 2; a normal run seeds; the start-up script is valid shell and starts the hub even if seeding fails', () => {
  assert.equal(spawnSync(process.execPath, ['src/seed.js'], { cwd: ROOT, encoding: 'utf8' }).status, 2);
  const data = tmp();
  const ok = spawnSync(process.execPath, ['src/seed.js', path.join(ROOT, 'suppliers'), data], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /seed: added vendor/);
  assert.ok(fs.existsSync(path.join(data, 'suppliers', 'venus', 'supplier.json')));
  const sh = fs.readFileSync(path.join(ROOT, 'docker-entrypoint.sh'), 'utf8');
  assert.equal(spawnSync('sh', ['-n', path.join(ROOT, 'docker-entrypoint.sh')]).status, 0);
  assert.match(sh, /node \/app\/src\/seed\.js \/app\/suppliers \/data \|\| echo /); assert.match(sh, /exec node \/app\/src\/cli\.js serve/);
  assert.match(fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8'), /COPY src \.\/src/);
});

test('recovery: a lost revision record never destroys an earlier backup; a failing record leaves the vendor untouched and is retried; an interrupted first copy is redone; archive match is exact', () => {
  const shipped = tmp(), data = tmp();
  put(shipped, 'v', OLD); seed(shipped, data, quiet); put(shipped, 'v', NEW, { rev: 1 }); seed(shipped, data, quiet);
  const dir = path.join(data, 'suppliers', 'v');
  fs.writeFileSync(path.join(dir, 'supplier.json'), JSON.stringify({ ...NEW, soap: { operation: 'OwnerEdit' } }));
  fs.writeFileSync(path.join(data, '.seeded-revisions'), 'v \n'); // the record is damaged
  assert.deepEqual(seed(shipped, data, quiet).updated, ['v']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'supplier.json.before-rev1.2'), 'utf8')).soap.operation, 'OwnerEdit', 'the edit that was replaced is still recoverable');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'supplier.json.before-rev1'), 'utf8')).soap.operation, 'Wrong', 'the first backup is untouched');
  // the record cannot be written (here: it is a directory): nothing is replaced, the container still starts, and it is retried next time
  const s2 = tmp(), d2 = tmp(); put(s2, 'v', OLD); seed(s2, d2, quiet); put(s2, 'v', NEW, { rev: 1 });
  fs.rmSync(path.join(d2, '.seeded-revisions'), { force: true }); fs.mkdirSync(path.join(d2, '.seeded-revisions'));
  const logs = []; const r = seed(s2, d2, (m) => logs.push(m));
  assert.deepEqual(r.updated, []); assert.equal(get(d2, 'v').soap.operation, 'Wrong'); assert.ok(logs.some((l) => l.startsWith('seed: v:')), logs.join('|'));
  assert.ok(!fs.readdirSync(path.join(d2, 'suppliers', 'v')).some((f) => f.endsWith('.tmp')), 'no temporary file is left behind');
  fs.rmdirSync(path.join(d2, '.seeded-revisions')); assert.deepEqual(seed(s2, d2, quiet).updated, ['v']);
  // an interrupted first copy leaves only a hidden temporary folder, which is cleaned up and redone
  const s3 = tmp(), d3 = tmp(); put(s3, 'w', NEW);
  fs.mkdirSync(path.join(d3, 'suppliers', '_seeding-w'), { recursive: true }); fs.writeFileSync(path.join(d3, 'suppliers', '_seeding-w', 'half'), 'x');
  assert.deepEqual(seed(s3, d3, quiet).copied, ['w']); assert.ok(fs.existsSync(path.join(d3, 'suppliers', 'w', 'supplier.json')) && !fs.existsSync(path.join(d3, 'suppliers', '_seeding-w')) && !fs.existsSync(path.join(d3, 'suppliers', 'w', 'half')));
  // archive match: "sun-diam-test" archived must not stop a new vendor "sun-diam" from being added; "sun-diam" archived must
  const s4 = tmp(), d4 = tmp(); put(s4, 'sun-diam', NEW);
  fs.mkdirSync(path.join(d4, 'suppliers', '_archive', 'sun-diam-test-1735000000000'), { recursive: true });
  assert.deepEqual(seed(s4, d4, quiet).copied, ['sun-diam']);
  const s5 = tmp(), d5 = tmp(); put(s5, 'sun-diam', NEW);
  fs.mkdirSync(path.join(d5, 'suppliers', '_archive', 'sun-diam-1735000000000'), { recursive: true });
  assert.deepEqual(seed(s5, d5, quiet).copied, []);
});
