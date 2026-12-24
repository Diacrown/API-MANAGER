import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';
import { createFeed, cleanItem, normShape, normGrade, normFluor, normClarity, normColor } from '../src/feed.js';
import { diffItems, stoneKey } from '../src/changes.js';

// Three vendors that name and write everything differently, with one certificate offered by two of them.
const A = [
  { Stock: 'A1', Shape: 'RD', Ct: 1.01, Col: 'e', Clr: 'vvs 1', Cut: 'EX', Pol: 'EX', Sym: 'VG', Fl: 'NON', Lab: 'gia', Cert: '1111', Rate: 5000, Img: 'https://cdn.alpha.example/1.jpg', Remarks: 'from Alpha Gems Ltd', Party: 'Alpha Gems' },
  { Stock: 'A2', Shape: 'PS', Ct: 0.5, Col: 'G', Clr: 'SI1', Cut: 'VG', Pol: 'VG', Sym: 'G', Fl: 'FNT', Lab: 'IGI', Cert: '2222', Rate: 1000 },
  { Stock: 'A3', Shape: 'OV', Ct: 2, Col: 'D', Clr: 'IF', Lab: 'GIA', Cert: '3333', Rate: 0 },                 // no price at all
];
const B = [
  { id: 'B1', shp: 'Round Brilliant', carats: '1.01', colour: 'E', purity: 'VVS1', make: 'Excellent', fluo: 'None', labx: 'GIA', report: '1111', total: 4800 }, // same certificate as A1, cheaper
  { id: 'B2', shp: 'Cushion Modified', carats: 3, colour: 'H', purity: 'VS2', fluo: 'MED BLUE', labx: 'GIA', report: '4444', total: 30000, vid: 'javascript:alert(1)' },
];
const C = [{ ref: 'C1', Shape: 'Heart', cts: 1.5, Color: 'K', Clarity: 'SI2', price: 2000, lab: 'HRD', no: '5555' }];
const MAPS = {
  alpha: { Stock: 'stockId', Shape: 'shape', Ct: 'carat', Col: 'color', Clr: 'clarity', Cut: 'cut', Pol: 'polish', Sym: 'symmetry', Fl: 'fluorescence', Lab: 'lab', Cert: 'certificateNo', Rate: 'pricePerCarat', Img: 'imageUrl', Remarks: 'comments' },
  beta: { id: 'stockId', shp: 'shape', carats: 'carat', colour: 'color', purity: 'clarity', make: 'cut', fluo: 'fluorescence', labx: 'lab', report: 'certificateNo', total: 'totalPrice', vid: 'videoUrl' },
  gamma: { ref: 'stockId', cts: 'carat', price: 'pricePerCarat', no: 'certificateNo' },
};
const ROWS = { alpha: A, beta: B, gamma: C };

function rig({ status = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-'));
  fs.mkdirSync(path.join(dir, 'data', 'snapshots'), { recursive: true });
  for (const [id, rows] of Object.entries(ROWS)) {
    fs.mkdirSync(path.join(dir, 'suppliers', id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', id, 'supplier.json'), JSON.stringify({ id, name: `Secret ${id} Ltd`, status: status[id] ?? 'live', protocol: 'rest', endpoint: `https://${id}.vendor.example/a`, rest: { method: 'GET', auth: { type: 'none' } }, fieldMap: MAPS[id], cache: { ttlSeconds: 86400 } }));
    const fields = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    fs.writeFileSync(path.join(dir, 'data', 'snapshots', `${id}.json`), JSON.stringify({ supplier: id, fetchedAt: new Date().toISOString(), format: 'json', count: rows.length, fields, rows }));
  }
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {}, fetchImpl: async () => { throw new Error('the test rig never calls a vendor'); } });
  const feed = createFeed({ hub, file: path.join(dir, 'data', 'feed.json') });
  return { dir, hub, feed };
}
const q = (s) => new URLSearchParams(s);
const run = (f, s = '', scope = ['*']) => f.query(scope, q(s));

test('values are normalised to one vocabulary', () => {
  assert.equal(normShape('RD'), 'Round'); assert.equal(normShape('Round Brilliant'), 'Round'); assert.equal(normShape('cushion modified'), 'Cushion'); assert.equal(normShape('weird cut'), 'Weird Cut');
  assert.equal(normGrade('EX'), 'Excellent'); assert.equal(normGrade('vg'), 'Very Good'); assert.equal(normGrade('ID'), 'Ideal');
  assert.equal(normFluor('NON'), 'None'); assert.equal(normFluor('MED BLUE'), 'Medium Blue'); assert.equal(normFluor('Very Strong'), 'Very Strong');
  assert.equal(normClarity('vvs 1'), 'VVS1'); assert.equal(normClarity('Flawless'), 'FL');
  assert.equal(normColor('e'), 'E'); assert.equal(normColor('fancy yellow'), 'Fancy Yellow');
});

test('cleanItem: standard fields only, junk dropped, a missing price is worked out', () => {
  const o = cleanItem({ stockId: 'X', carat: 2, pricePerCarat: 1000, color: 'n/a', lab: '-', imageUrl: 'ftp://x/y', videoUrl: 'javascript:alert(1)', secretColumn: 'cost 500', comments: 'Bought from Acme', totalPrice: 0 });
  assert.deepEqual(o, { stockId: 'X', carat: 2, pricePerCarat: 1000, totalPrice: 2000 });
  assert.equal(cleanItem({ carat: 2, totalPrice: 5000 }).pricePerCarat, 2500);
});

test('combined feed: one clean list, neutral names, duplicates removed, no-price hidden, nothing vendor-specific leaks', () => {
  const { feed } = rig();
  const r = run(feed);
  const text = JSON.stringify(r);
  for (const leak of ['alpha', 'beta', 'gamma', 'Secret', 'vendor.example', 'Alpha Gems', 'Party', 'Remarks', 'javascript:']) assert.ok(!text.includes(leak), `leaked: ${leak}`);
  assert.equal(r.total, 4);
});

test('combined feed contents', () => {
  const { feed } = rig();
  const r = run(feed);
  // alpha: A1 (dup, loses to B1), A2, A3 (no price, hidden); beta: B1, B2; gamma: C1  =>  A2, B1, B2, C1 = 4... plus nothing else
  assert.equal(r.total, 4);
  const byCert = Object.fromEntries(r.items.map((i) => [i.certificateNo, i]));
  assert.equal(byCert['1111'].totalPrice, 4800, 'the cheaper offer of the duplicated certificate wins');
  assert.equal(byCert['1111'].shape, 'Round'); assert.equal(byCert['1111'].cut, 'Excellent'); assert.equal(byCert['1111'].fluorescence, 'None'); assert.equal(byCert['1111'].clarity, 'VVS1');
  assert.equal(byCert['4444'].fluorescence, 'Medium Blue'); assert.equal(byCert['4444'].shape, 'Cushion'); assert.equal(byCert['4444'].pricePerCarat, 10000, 'per-carat price worked out from the total');
  assert.equal(byCert['4444'].videoUrl, undefined, 'a javascript: link is never published');
  assert.equal(byCert['2222'].totalPrice, 500, 'total worked out from per-carat x carat');
  assert.equal(byCert['2222'].fluorescence, 'Faint'); assert.equal(byCert['2222'].lab, 'IGI');
  assert.match(byCert['1111'].id, /^[a-z0-9]{6}-B1$/);
  assert.ok(r.sources.every((s) => /^[a-z0-9]{6}$/.test(s.source)));
  assert.equal(r.sources.reduce((n, s) => n + s.count, 0), 4);
});

test('filters, ranges, sorting and paging', () => {
  const { feed } = rig();
  assert.deepEqual(run(feed, 'shape=RD').items.map((i) => i.certificateNo), ['1111'], 'a vendor-style code finds the clean value');
  assert.deepEqual(run(feed, 'color=D-F').items.map((i) => i.certificateNo), ['1111']);
  assert.deepEqual(run(feed, 'color=D-H&sort=carat').items.map((i) => i.certificateNo), ['2222', '1111', '4444']);
  assert.deepEqual(run(feed, 'clarity=IF-VS2').items.map((i) => i.certificateNo).sort(), ['1111', '4444']);
  assert.deepEqual(run(feed, 'carat_min=1&carat_max=2&sort=-price').items.map((i) => i.certificateNo), ['1111', '5555']);
  assert.deepEqual(run(feed, 'price_max=1000').items.map((i) => i.certificateNo), ['2222']);
  assert.deepEqual(run(feed, 'lab=igi,hrd&sort=price').items.map((i) => i.certificateNo), ['2222', '5555']);
  assert.deepEqual(run(feed, 'q=1111').items.map((i) => i.certificateNo), ['1111']);
  assert.equal(run(feed, 'has_video=1').matches, 0);
  const page = run(feed, 'sort=price&limit=2&offset=1');
  assert.equal(page.matches, 4); assert.equal(page.items.length, 2); assert.equal(page.limit, 2); assert.equal(page.offset, 1);
  assert.deepEqual(page.items.map((i) => i.totalPrice), [3000, 4800]);
});

test('bad query values are errors, not silently ignored', () => {
  const { feed } = rig();
  for (const bad of ['carat_min=abc', 'sort=colour', 'limit=-1', 'offset=1.5', 'color=D-9', 'clarity=IF-ZZ']) assert.throws(() => run(feed, bad), /must be|not valid/, bad);
});

test('quality switches: require image / certificate, keep duplicates and no-price stones when asked', () => {
  const { feed } = rig();
  feed.setSettings({ requirePrice: false });
  assert.equal(run(feed).total, 5, 'A3 (no price) is back');
  feed.setSettings({ dedupe: false });
  assert.equal(run(feed).total, 6, 'both copies of certificate 1111');
  feed.setSettings({ requireImage: true });
  assert.equal(run(feed).total, 1, 'only A1 has a picture');
  assert.throws(() => feed.setSettings({ dedupe: 'yes' }), /true or false/);
});

test('only live vendors are included, and a key only sees its own vendors', () => {
  const { feed } = rig({ status: { gamma: 'paused', beta: 'unverified' } });
  const r = run(feed);
  assert.deepEqual(r.items.map((i) => i.certificateNo).sort(), ['1111', '2222']);
  const full = rig().feed;
  const onlyBeta = full.query(['beta'], q(''));
  assert.deepEqual(onlyBeta.items.map((i) => i.certificateNo).sort(), ['1111', '4444']);
  assert.equal(onlyBeta.sources.length, 1);
  assert.equal(full.query([], q('')).total, 0);
});

test('markup is applied in the combined feed and a vendor with an invalid price setup is left out, not leaked at cost', () => {
  const { feed, hub } = rig();
  hub.update('gamma', { pricing: { mode: 'custom', markup: { type: 'percent', value: 10 } } });
  assert.equal(run(feed, 'q=5555').items[0].pricePerCarat, 2200);
  hub.update('gamma', { fieldMap: {} }); // price column no longer mapped, but a markup is set
  assert.equal(run(feed, 'q=5555').matches, 0);
  assert.equal(run(feed).total, 3);
});

test('public names: stable, editable, unique, never the real id', () => {
  const { feed, hub } = rig();
  const a = feed.aliasOf('alpha');
  assert.equal(feed.aliasOf('alpha'), a, 'stable');
  assert.equal(feed.setAlias('alpha', 'Prime1'), 'prime1');
  assert.throws(() => feed.setAlias('beta', 'prime1'), /already used/);
  assert.throws(() => feed.setAlias('beta', 'a b'), /2-12/);
  assert.throws(() => feed.setAlias('beta', 'gamma'), /real id/);
  assert.throws(() => feed.setAlias('nope', 'abc'), /nope|unknown|Unknown/i);
  assert.ok(run(feed).items.some((i) => i.id.startsWith('prime1-')));
  assert.notEqual(feed.reshuffleAlias('alpha'), 'prime1');
  void hub;
});

test('aliases and settings survive a restart', () => {
  const { feed, dir, hub } = rig();
  feed.setAlias('alpha', 'keepme'); feed.setSettings({ requireImage: true });
  const again = createFeed({ hub, file: path.join(dir, 'data', 'feed.json') });
  assert.equal(again.aliasOf('alpha'), 'keepme');
  assert.equal(again.overview().settings.requireImage, true);
});

// ---------- changes ----------
test('diffItems finds new, gone and repriced stones by certificate, then stock id', () => {
  const prev = [{ certificateNo: '1', lab: 'GIA', totalPrice: 100 }, { certificateNo: '2', lab: 'GIA', totalPrice: 200 }, { stockId: 'S9', totalPrice: 50 }, { carat: 1 }];
  const next = [{ certificateNo: '1', lab: 'GIA', totalPrice: 90 }, { certificateNo: '3', lab: 'GIA', totalPrice: 300 }, { stockId: 'S9', totalPrice: 50 }];
  const d = diffItems(prev, next);
  assert.deepEqual(d.added.map((x) => x.certificateNo), ['3']);
  assert.deepEqual(d.removed.map((x) => x.certificateNo), ['2']);
  assert.equal(d.repriced.length, 1); assert.equal(d.repriced[0].was.totalPrice, 100); assert.equal(d.repriced[0].item.totalPrice, 90);
  assert.equal(stoneKey({ carat: 1 }), null);
  assert.equal(stoneKey({ certificateNo: ' ab 1', lab: 'gia' }), 'c:GIA:AB 1');
});

test('refreshing records changes (the first fetch is only a baseline) and the public changes feed shows marked-up prices under neutral names', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chg-'));
  fs.mkdirSync(path.join(dir, 'suppliers', 'alpha'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'alpha', 'supplier.json'), JSON.stringify({ id: 'alpha', name: 'Secret Alpha', status: 'live', protocol: 'rest', endpoint: 'https://alpha.vendor.example/a', rest: { method: 'GET', auth: { type: 'none' } }, fieldMap: { s: 'stockId', c: 'carat', p: 'totalPrice', n: 'certificateNo', l: 'lab' }, pricing: { mode: 'custom', markup: { type: 'percent', value: 10 } }, cache: { ttlSeconds: 1 } }));
  let rows = [{ s: 'A', c: 1, p: 1000, n: '10', l: 'GIA' }, { s: 'B', c: 1, p: 2000, n: '20', l: 'GIA' }];
  let t = Date.parse('2030-03-01T00:00:00Z');
  const fetchImpl = async () => new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } });
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {}, fetchImpl, now: () => t });
  const feed = createFeed({ hub, file: path.join(dir, 'data', 'feed.json') });
  await hub.refresh('alpha');                       // baseline
  assert.equal(feed.changes(['*'], q('since=2000-01-01')).total, 0);
  t += 60_000; rows = [{ s: 'A', c: 1, p: 900, n: '10', l: 'GIA' }, { s: 'C', c: 2, p: 5000, n: '30', l: 'GIA' }];
  await hub.refresh('alpha');
  const r = feed.changes(['*'], q('since=2000-01-01'));
  assert.deepEqual(r.events.map((e) => e.type).sort(), ['added', 'removed', 'repriced']);
  const rep = r.events.find((e) => e.type === 'repriced');
  assert.equal(rep.item.totalPrice, 990, 'new price with 10% markup'); assert.equal(rep.was.totalPrice, 1100, 'old price with 10% markup');
  assert.equal(r.events.find((e) => e.type === 'added').item.totalPrice, 5500);
  const text = JSON.stringify(r);
  assert.ok(!text.includes('alpha') && !text.includes('Secret'), 'no vendor identity');
  assert.equal(r.daily[0].added, 1);
  assert.equal(feed.changes(['*'], q('since=2000-01-01&type=removed')).total, 1);
  assert.equal(feed.changes([], q('since=2000-01-01')).total, 0, 'a key without this vendor sees nothing');
  assert.throws(() => feed.changes(['*'], q('since=yesterday')), /since/);
});

// ---------- over HTTP ----------
test('HTTP: /api/stock needs a key, honours scope, returns 400 for bad filters; per-vendor route still works', async () => {
  const { dir, hub, feed } = rig();
  const keys = createKeys({ file: path.join(dir, 'keys.json') });
  const all = keys.create({ label: 'all', vendors: ['*'] }), one = keys.create({ label: 'one', vendors: ['beta'] });
  const srv = createServer({ hub, env: { ADMIN_PASSWORD: 'x' }, keys, feed });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = async (p, key) => { const res = await fetch(base + p, { headers: key ? { 'x-api-key': key.key ?? key } : {} }); return { status: res.status, body: await res.json() }; };
  assert.equal((await get('/api/stock')).status, 401);
  assert.equal((await get('/api/stock', all)).body.total, 4);
  assert.equal((await get('/api/stock', one)).body.total, 2);
  const bad = await get('/api/stock?carat_min=abc', all);
  assert.equal(bad.status, 400); assert.match(bad.body.message, /carat_min/);
  assert.equal((await get('/api/stock/alpha?limit=1', all)).status, 200);
  assert.equal((await get('/api/stock/alpha', one)).status, 403);
  assert.equal((await get('/api/changes', all)).status, 200);
  srv.close();
});

test('HTTP: API docs and OpenAPI are public and say nothing about vendors; per-key rate limit answers 429 with Retry-After', async () => {
  const { dir, hub, feed } = rig();
  const keys = createKeys({ file: path.join(dir, 'keys.json') });
  const k = keys.create({ label: 'a', vendors: ['*'] });
  const srv = createServer({ hub, env: { ADMIN_PASSWORD: 'x', API_RATE_LIMIT_PER_MINUTE: '3', PUBLIC_BASE_URL: 'https://stock.example.com' }, keys, feed });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const spec = await (await fetch(`${base}/api/openapi.json`)).json();
  assert.equal(spec.openapi, '3.0.3'); assert.ok(spec.paths['/api/stock'] && spec.paths['/api/changes']); assert.equal(spec.servers[0].url, 'https://stock.example.com');
  const page = await fetch(`${base}/api/docs`);
  assert.equal(page.status, 200); assert.match(page.headers.get('content-type'), /text\/html/);
  const html = await page.text();
  assert.match(html, /carat_min/); assert.ok(!/<script|style=|onclick/i.test(html), 'must work under the strict security policy');
  for (const leak of ['alpha', 'beta', 'gamma', 'Secret']) assert.ok(!html.includes(leak) && !JSON.stringify(spec).includes(leak));
  const hit = () => fetch(`${base}/api/stock?limit=1`, { headers: { 'x-api-key': k.key } });
  assert.deepEqual([(await hit()).status, (await hit()).status, (await hit()).status], [200, 200, 200]);
  const over = await hit();
  assert.equal(over.status, 429); assert.ok(Number(over.headers.get('retry-after')) >= 1);
  srv.close();
});

test('console: combined-feed overview, preview, public name and switches', async () => {
  const { dir, hub, feed } = rig();
  const env = { ADMIN_PASSWORD: 'pw-test' };
  const srv = createServer({ hub, env, keys: createKeys({ file: path.join(dir, 'keys.json') }), feed });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc && p.endsWith('/login')) cookie = sc.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  assert.equal((await call('GET', '/admin/api/feed')).status, 401);
  await call('POST', '/admin/api/login', { password: 'pw-test' });
  const o = await call('GET', '/admin/api/feed');
  assert.equal(o.body.total, 4); assert.equal(o.body.dropped.duplicates, 1); assert.equal(o.body.dropped.noPrice, 1); assert.equal(o.body.vendors.length, 3);
  assert.equal((await call('GET', '/admin/api/feed/preview?shape=Round')).body.matches, 1);
  assert.equal((await call('GET', '/admin/api/feed/preview?carat_min=x')).status, 400);
  assert.equal((await call('PUT', '/admin/api/feed/alias/alpha', { alias: 'prime' })).status, 200);
  assert.equal((await call('PUT', '/admin/api/feed/alias/beta', { alias: 'prime' })).status, 400);
  assert.equal((await call('PUT', '/admin/api/feed/alias/nope', { alias: 'zzz' })).status, 404);
  assert.equal((await call('PUT', '/admin/api/feed/settings', { requireImage: true })).body.settings.requireImage, true);
  assert.equal((await call('PUT', '/admin/api/feed/settings', { requireImage: 'maybe' })).status, 400);
  srv.close();
});

test('an empty answer from a vendor never replaces good stock, and a vendor id like "constructor" is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-'));
  fs.mkdirSync(path.join(dir, 'suppliers', 'alpha'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'alpha', 'supplier.json'), JSON.stringify({ id: 'alpha', name: 'A', status: 'live', protocol: 'rest', endpoint: 'https://a.example/x', rest: { method: 'GET', auth: { type: 'none' } }, fieldMap: { s: 'stockId' }, cache: { ttlSeconds: 1 } }));
  let rows = [{ s: '1' }, { s: '2' }, { s: '3' }];
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {}, fetchImpl: async () => new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } }) });
  assert.equal((await hub.refresh('alpha')).count, 3);
  rows = [];
  const r = await hub.refresh('alpha');
  assert.equal(r.cache, 'stale'); assert.equal(r.reasonCode, 'empty_response'); assert.equal(r.count, 3);
  assert.match(r.reason, /empty list/);
  assert.throws(() => hub.create({ id: 'constructor', name: 'x', protocol: 'rest', endpoint: 'https://x.example/a' }), /reserved/);
});

test('the combined feed answers from one registry load, however many vendors there are', () => {
  const { feed, hub } = rig();
  let reads = 0;
  const orig = fs.readFileSync;
  fs.readFileSync = function (f, ...a) { if (String(f).endsWith('supplier.json')) reads++; return orig.call(this, f, ...a); };
  try { run(feed); run(feed, 'shape=Round'); } finally { fs.readFileSync = orig; }
  assert.ok(reads <= 6, `expected at most 3 reads per query, got ${reads}`);
  void hub;
});

test('a feed-only key can use the combined feed but never vendor names or per-vendor lists', async () => {
  const { dir, hub, feed } = rig();
  const keys = createKeys({ file: path.join(dir, 'keys.json') });
  const fo = keys.create({ label: 'site', vendors: ['*'], feedOnly: true });
  assert.throws(() => keys.create({ label: 'x', feedOnly: 'yes' }), /true or false/);
  const srv = createServer({ hub, env: { ADMIN_PASSWORD: 'x' }, keys, feed });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = async (p) => { const res = await fetch(base + p, { headers: { 'x-api-key': fo.key } }); return { status: res.status, text: await res.text() }; };
  assert.equal((await get('/api/stock')).status, 200);
  assert.equal((await get('/api/changes')).status, 200);
  for (const p of ['/api/suppliers', '/api/suppliers/alpha', '/api/stock/alpha']) { const r = await get(p); assert.equal(r.status, 403, p); assert.ok(!r.text.includes('Secret'), p); }
  assert.equal(keys.list().find((k) => k.id === fo.id).feedOnly, true);
  srv.close();
});
