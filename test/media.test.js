import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';
import { createFeed } from '../src/feed.js';
import http from 'node:http';
import { createMedia, guardedDownload } from '../src/media.js';

const ROWS = [
  { Stock: 'A1', Shape: 'RD', Ct: 1, Cert: '1111', Rate: 5000, Img: 'https://cdn.secretvendor.example/p/1.jpg', Vid: 'https://v.secretvendor.example/clip.mp4', Crt: 'https://lab.example/view?id=1' },
  { Stock: 'A 2/x', Shape: 'PS', Ct: 2, Cert: '2222', Rate: 1000, Img: 'https://cdn.secretvendor.example/p/2.jpg', Crt: 'https://files.secretvendor.example/c.pdf' },
  { Stock: 'A3', Shape: 'OV', Ct: 3, Cert: '3333', Rate: 1000 },
];
const MAP = { Stock: 'stockId', Shape: 'shape', Ct: 'carat', Cert: 'certificateNo', Rate: 'pricePerCarat', Img: 'imageUrl', Vid: 'videoUrl', Crt: 'certificateUrl' };

async function rig({ download, maxCacheBytes, maxConcurrent, now } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  fs.mkdirSync(path.join(dir, 'data', 'snapshots'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'suppliers', 'alpha'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'alpha', 'supplier.json'), JSON.stringify({ id: 'alpha', name: 'Secret Alpha Ltd', status: 'live', protocol: 'rest', endpoint: 'https://alpha.vendor.example/a', rest: { method: 'GET', auth: { type: 'none' }, query: [], headers: [], body: { type: 'none', fields: [] }, pagination: { type: 'none' } }, response: { recordPath: null }, fieldMap: MAP, cache: { ttlSeconds: 900 }, timeoutSeconds: 30, notes: [] }));
  fs.writeFileSync(path.join(dir, 'data', 'snapshots', 'alpha.json'), JSON.stringify({ supplier: 'alpha', fetchedAt: new Date().toISOString(), format: 'json', count: ROWS.length, fields: Object.keys(ROWS[0]), rows: ROWS }));
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {}, fetchImpl: async () => { throw new Error('no network in tests'); } });
  const feed = createFeed({ hub, file: path.join(dir, 'data', 'feed.json') });
  const calls = [];
  const dl = download ?? (async (url, dest) => { fs.writeFileSync(dest, Buffer.from('0123456789abcdefghij')); return { type: 'image/jpeg', size: 20 }; });
  const media = createMedia({ feed, dir: path.join(dir, 'data', 'media'), signingKey: crypto.randomBytes(32), download: async (...a) => { calls.push(a[0]); return dl(...a); }, maxCacheBytes, maxConcurrent, ...(now ? { now } : {}) });
  const keys = createKeys({ file: path.join(dir, 'data', 'api-keys.json') });
  const key = keys.create({ label: 'k', vendors: ['*'] }).key;
  const srv = createServer({ hub, env: { ADMIN_PASSWORD: 'pw-test', PUBLIC_BASE_URL: 'https://hub.example' }, keys, feed, media });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const api = async (p) => { const r = await fetch(base + p, { headers: { 'x-api-key': key } }); return { status: r.status, body: await r.json() }; };
  const raw = (p, headers = {}, method = 'GET') => fetch(base + p, { method, headers });
  const local = (u) => u.replace('https://hub.example', '');
  return { dir, hub, feed, media, srv, api, raw, calls, local };
}

test('pictures are linked on this hub, with no trace of the vendor; videos and certificates only in "all" mode and only when they are files', async () => {
  const t = await rig();
  let r = await t.api('/api/stock?sort=carat');
  const a1 = r.body.items.find((i) => i.certificateNo === '1111'), a2 = r.body.items.find((i) => i.certificateNo === '2222'), a3 = r.body.items.find((i) => i.certificateNo === '3333');
  assert.match(a1.imageUrl, /^https:\/\/hub\.example\/api\/media\/[\w.~%-]+\/image\?s=[\w-]{22}$/);
  assert.equal(a1.videoUrl, 'https://v.secretvendor.example/clip.mp4', 'images only by default');
  assert.equal(a3.imageUrl, undefined);
  assert.ok(!JSON.stringify(r.body.items).includes('cdn.secretvendor'));
  assert.ok(a2.imageUrl.includes(encodeURIComponent(a2.id)), 'ids with odd characters are encoded');
  t.feed.setSettings({ mediaProxy: 'all' });
  r = await t.api('/api/stock?sort=carat');
  const b1 = r.body.items.find((i) => i.certificateNo === '1111'), b2 = r.body.items.find((i) => i.certificateNo === '2222');
  assert.match(b1.videoUrl, /\/video\?s=/); assert.equal(b1.certificateUrl, 'https://lab.example/view?id=1', 'a web page cannot be proxied and stays as is');
  assert.match(b2.certificateUrl, /\/certificate\?s=/);
  assert.equal(b1.imageUrl, a1.imageUrl, 'links are stable');
  t.feed.setSettings({ mediaProxy: 'off' });
  assert.equal((await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '1111').imageUrl, 'https://cdn.secretvendor.example/p/1.jpg');
  assert.throws(() => t.feed.setSettings({ mediaProxy: 'everything' }), /off, images or all/);
  t.srv.close();
});

test('the media link works without an API key, is cached, supports ranges and conditional requests, and is locked down', async () => {
  const t = await rig();
  const item = (await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '1111');
  const url = t.local(item.imageUrl);
  const res = await t.raw(url);
  assert.equal(res.status, 200); assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal(await res.text(), '0123456789abcdefghij');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff'); assert.match(res.headers.get('content-security-policy'), /sandbox/); assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.ok(!JSON.stringify([...res.headers]).toLowerCase().includes('secretvendor'));
  await (await t.raw(url)).arrayBuffer();
  assert.equal(t.calls.length, 1, 'the vendor was asked once');
  const part = await t.raw(url, { range: 'bytes=5-9' });
  assert.equal(part.status, 206); assert.equal(await part.text(), '56789'); assert.equal(part.headers.get('content-range'), 'bytes 5-9/20');
  assert.equal((await t.raw(url, { range: 'bytes=-4' })).status, 206);
  assert.equal((await t.raw(url, { range: 'bytes=50-60' })).status, 416);
  const etag = res.headers.get('etag');
  assert.equal((await t.raw(url, { 'if-none-match': etag })).status, 304);
  assert.equal((await t.raw(url, {}, 'HEAD')).status, 200);
  assert.equal((await t.raw(url, {}, 'POST')).status, 405);
  t.srv.close();
});

test('forged or misused links are refused: bad signature, wrong kind, unknown stone, a kind the stone has no link for', async () => {
  const t = await rig();
  const item = (await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '1111');
  const u = new URL(item.imageUrl); const id = u.pathname.split('/')[3];
  assert.equal((await t.raw(`/api/media/${id}/image?s=AAAAAAAAAAAAAAAAAAAAAA`)).status, 404);
  assert.equal((await t.raw(`/api/media/${id}/image`)).status, 404);
  assert.equal((await t.raw(`/api/media/${id}/video?s=${u.searchParams.get('s')}`)).status, 404, 'a signature is for one kind only');
  const other = t.media.sigOf('nobody-X', 'image');
  assert.equal((await t.raw(`/api/media/nobody-X/image?s=${other}`)).status, 404, 'signed, but not a stone in the feed');
  const a3 = (await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '3333');
  assert.equal((await t.raw(`/api/media/${encodeURIComponent(a3.id)}/image?s=${t.media.sigOf(a3.id, 'image')}`)).status, 404, 'no picture link on that stone');
  assert.equal((await t.raw('/api/media/%E0%A4%A/image?s=x')).status, 404);
  assert.equal(t.calls.length, 0, 'nothing was fetched for any of these');
  t.srv.close();
});

test('only real picture files are served: HTML, SVG and other types are refused, and a failing source is not hammered', async () => {
  for (const type of ['text/html', 'image/svg+xml', 'application/javascript']) {
    const t = await rig({ download: async (url, dest) => { fs.writeFileSync(dest, '<script>alert(1)</script>'); return { type, size: 25 }; } });
    const item = (await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '1111');
    const u = t.local(item.imageUrl);
    assert.equal((await t.raw(u)).status, 502, type);
    assert.deepEqual(fs.existsSync(path.join(t.dir, 'data', 'media')) ? fs.readdirSync(path.join(t.dir, 'data', 'media')).filter((f) => f.endsWith('.bin')) : [], [], 'nothing kept');
    await t.raw(u); assert.equal(t.calls.length, 1, 'a failure is remembered for a few minutes');
    t.srv.close();
  }
  const t = await rig({ download: async () => { throw new Error('the file is too large'); } });
  const item = (await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '1111');
  const res = await t.raw(t.local(item.imageUrl));
  assert.equal(res.status, 502); assert.ok(!(await res.text()).includes('too large'), 'no internals in the error');
  t.srv.close();
});

test('a stale copy is served when the source is down; an expired copy is refreshed when it is up', async () => {
  let clock = 1_000_000, fail = false, n = 0;
  const t = await rig({ now: () => clock, download: async (url, dest) => { if (fail) throw new Error('down'); n++; fs.writeFileSync(dest, `v${n}`); return { type: 'image/png', size: `v${n}`.length }; } });
  const u = t.local((await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '1111').imageUrl);
  assert.equal(await (await t.raw(u)).text(), 'v1');
  clock += 8 * 86_400_000; fail = true;
  assert.equal(await (await t.raw(u)).text(), 'v1', 'stale but available');
  fail = false;
  assert.equal(await (await t.raw(u)).text(), 'v1', 'a failure is remembered for a few minutes: no new attempt yet');
  clock += 6 * 60_000;
  assert.equal(await (await t.raw(u)).text(), 'v2', 'refreshed');
  t.srv.close();
});

test('the cache is size-limited, and busy periods answer 503 instead of piling up downloads', async () => {
  const big = Buffer.alloc(600); let clock = 5_000_000;
  const t = await rig({ maxCacheBytes: 1000, now: () => clock, download: async (url, dest) => { fs.writeFileSync(dest, big); return { type: 'image/jpeg', size: 600 }; } });
  const items = (await t.api('/api/stock')).body.items.filter((i) => i.imageUrl);
  assert.equal(items.length, 2);
  for (const it of items) { await (await t.raw(t.local(it.imageUrl))).arrayBuffer(); await new Promise((r) => setTimeout(r, 30)); clock += 61_000; }
  await new Promise((r) => setTimeout(r, 150));
  await (await t.raw(t.local(items[0].imageUrl))).arrayBuffer(); await new Promise((r) => setTimeout(r, 150));
  const st = await t.media.stats();
  assert.ok(st.bytes <= 1000, `cache over its limit: ${st.bytes}`);
  t.srv.close();

  let release; const gate = new Promise((r) => (release = r));
  const t2 = await rig({ maxConcurrent: 1, download: async (url, dest) => { await gate; fs.writeFileSync(dest, 'x'); return { type: 'image/jpeg', size: 1 }; } });
  const [i1, i2] = (await t2.api('/api/stock')).body.items.filter((i) => i.imageUrl);
  const first = t2.raw(t2.local(i1.imageUrl));
  await new Promise((r) => setTimeout(r, 50));
  const second = await t2.raw(t2.local(i2.imageUrl));
  assert.equal(second.status, 503); assert.equal(second.headers.get('retry-after'), '5');
  release(); assert.equal((await first).status, 200);
  t2.srv.close();
});

test('the downloader refuses anything that is not a public web address', async () => {
  const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dl-')), 'f');
  const privateDns = (host, opts, cb) => { const a = [{ address: '10.1.2.3', family: 4 }]; return opts?.all ? cb(null, a) : cb(null, a[0].address, 4); };
  const bad = ['http://127.0.0.1/x.jpg', 'http://localhost/x.jpg', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/x', 'http://10.0.0.5:8080/x', 'http://192.168.1.1/x', 'ftp://example.com/x.jpg', 'file:///etc/passwd', 'http://user:pw@example.com/x', 'http://metadata.internal/x', 'not a url', 'http://[::ffff:127.0.0.1]/x', 'http://0x7f.1/x', 'http://2130706433/x'];
  for (const u of bad) await assert.rejects(guardedDownload(u, dest, { maxBytes: 1000, lookup: privateDns }), undefined, u);
  await assert.rejects(guardedDownload('https://looks-public.example/x.jpg', dest, { maxBytes: 1000, lookup: privateDns }), /public website/, 'a public name that resolves to a private address');
  assert.equal(fs.existsSync(dest), false);
});

test('the console shows the setting and cache size; a bad value is a clean 400', async () => {
  const t = await rig();
  await (await t.raw(t.local((await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '1111').imageUrl))).arrayBuffer();
  const login = await fetch(`http://127.0.0.1:${t.srv.address().port}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown' }, body: JSON.stringify({ password: 'pw-test' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${t.srv.address().port}/admin/api${p}`, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const o = (await call('GET', '/feed')).body;
  assert.equal(o.settings.mediaProxy, 'images'); assert.equal(o.media.enabled, true); assert.equal(o.media.files, 1);
  assert.equal((await call('PUT', '/feed/settings', { mediaProxy: 'nope' })).status, 400);
  assert.equal((await call('PUT', '/feed/settings', { mediaProxy: 'all' })).status, 200);
  assert.equal((await call('POST', '/feed/media/clear')).status, 200);
  assert.equal((await call('GET', '/feed')).body.media.files, 0);
  t.srv.close();
});

test('one stone with an un-encodable id cannot break the whole feed; with the proxy unavailable, links are left out (never the vendor address)', async () => {
  const t = await rig();
  const row = { Stock: 'B\ud800', Shape: 'RD', Ct: 1, Cert: '9999', Rate: 100, Img: 'https://cdn.secretvendor.example/p/9.jpg' };
  const snap = path.join(t.dir, 'data', 'snapshots', 'alpha.json');
  const j = JSON.parse(fs.readFileSync(snap, 'utf8')); j.rows.push(row); j.count = j.rows.length; fs.writeFileSync(snap, JSON.stringify(j));
  const r = await t.api('/api/stock');
  assert.equal(r.status, 200);
  const bad = r.body.items.find((i) => i.certificateNo === '9999');
  assert.equal(bad.imageUrl, undefined, 'link left out, not the vendor address');
  assert.ok(r.body.items.find((i) => i.certificateNo === '1111').imageUrl.includes('/api/media/'));
  const off = createMedia({ feed: t.feed, dir: path.join(t.dir, 'x'), signingKey: null });
  const out = off.rewrite({ id: 'a-1', imageUrl: 'https://cdn.secretvendor.example/1.jpg', videoUrl: 'https://v.example/a.mp4' }, 'all');
  assert.deepEqual(out, { id: 'a-1' });
  assert.equal(off.rewrite({ id: 'a-1', imageUrl: 'https://x.example/1.jpg' }, 'off').imageUrl, 'https://x.example/1.jpg');
  t.srv.close();
});

test('a link given to a key limited to one vendor still works when another vendor lists the same certificate cheaper', async () => {
  const t = await rig();
  fs.mkdirSync(path.join(t.dir, 'suppliers', 'beta'), { recursive: true });
  const cfg = JSON.parse(fs.readFileSync(path.join(t.dir, 'suppliers', 'alpha', 'supplier.json'), 'utf8'));
  fs.writeFileSync(path.join(t.dir, 'suppliers', 'beta', 'supplier.json'), JSON.stringify({ ...cfg, id: 'beta', name: 'Beta Ltd' }));
  const cheaper = ROWS.map((r) => ({ ...r, Rate: r.Rate / 2, Img: r.Img && r.Img.replace('secretvendor', 'betavendor') }));
  fs.writeFileSync(path.join(t.dir, 'data', 'snapshots', 'beta.json'), JSON.stringify({ supplier: 'beta', fetchedAt: new Date().toISOString(), format: 'json', count: cheaper.length, fields: Object.keys(cheaper[0]), rows: cheaper }));
  const keys = createKeys({ file: path.join(t.dir, 'data', 'k2.json') });
  const scoped = keys.create({ label: 's', vendors: ['alpha'] }).key;
  const srv2 = createServer({ hub: t.hub, env: { PUBLIC_BASE_URL: 'https://hub.example' }, keys, feed: t.feed, media: t.media });
  await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv2.address().port}`;
  const body = await (await fetch(`${base}/api/stock`, { headers: { 'x-api-key': scoped } })).json();
  const item = body.items.find((i) => i.certificateNo === '1111');
  assert.ok(item?.imageUrl, 'the scoped key sees its own copy');
  assert.equal((await fetch(base + item.imageUrl.replace('https://hub.example', ''))).status, 200, 'and its link works');
  srv2.close(); t.srv.close();
});

test('the downloader: a file of the wrong type is refused from the headers, an empty file is refused, a dripping source hits the overall deadline', async () => {
  const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dl2-')), 'f');
  const publicDns = (host, opts, cb) => { const a = [{ address: '93.184.216.34', family: 4 }]; return opts?.all ? cb(null, a) : cb(null, a[0].address, 4); };
  let mode = 'html';
  const origin = http.createServer((req, res) => {
    if (mode === 'html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('x'.repeat(3_000_000)); }
    else if (mode === 'drip') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); const iv = setInterval(() => res.write('x'), 100); res.on('close', () => clearInterval(iv)); }
    else { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(); }
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const realRequest = http.request;
  http.request = (u, opts, cb) => realRequest({ hostname: '127.0.0.1', port: origin.address().port, path: '/', method: 'GET', headers: opts.headers, timeout: opts.timeout }, cb); // the test origin lives on loopback; the public-address checks above it still ran
  try {
    const accept = (type) => /^image\//.test(type);
    await assert.rejects(guardedDownload('http://public.example/a', dest, { maxBytes: 10_000_000, lookup: publicDns, accept }), /right kind/);
    assert.equal(fs.existsSync(dest), false, 'nothing was written for the wrong type');
    mode = 'empty';
    const e = await guardedDownload('http://public.example/a', dest, { maxBytes: 1000, lookup: publicDns, accept });
    assert.equal(e.size, 0, 'the downloader reports it; createMedia refuses to keep it');
    mode = 'drip';
    const t0 = Date.now();
    await assert.rejects(guardedDownload('http://public.example/a', dest, { maxBytes: 10_000_000, timeoutMs: 1000, deadlineMs: 600, lookup: publicDns, accept }), /too long/);
    assert.ok(Date.now() - t0 < 2500);
  } finally { http.request = realRequest; origin.close(); origin.closeAllConnections?.(); }
});

test('empty files are not kept; an expired copy whose source is down is served without waiting on the source each time', async () => {
  let clock = 1_000_000, mode = 'empty', attempts = 0;
  const t = await rig({ now: () => clock, download: async (url, dest) => { attempts++; if (mode === 'empty') { fs.writeFileSync(dest, ''); return { type: 'image/jpeg', size: 0 }; } if (mode === 'down') throw new Error('down'); fs.writeFileSync(dest, 'ok!'); return { type: 'image/jpeg', size: 3 }; } });
  const u = t.local((await t.api('/api/stock')).body.items.find((i) => i.certificateNo === '1111').imageUrl);
  assert.equal((await t.raw(u)).status, 502);
  clock += 6 * 60_000; mode = 'ok';
  assert.equal(await (await t.raw(u)).text(), 'ok!');
  clock += 8 * 86_400_000; mode = 'down'; attempts = 0;
  for (let i = 0; i < 3; i++) assert.equal(await (await t.raw(u)).text(), 'ok!');
  assert.equal(attempts, 1, 'the source was tried once, then left alone for a few minutes');
  t.srv.close();
});

test('a flood of picture requests from many addresses cannot reset the API keys\' rate limits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rl-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {} });
  const keys = createKeys({ file: path.join(dir, 'data', 'api-keys.json') });
  const key = keys.create({ label: 'k', vendors: ['*'] }).key;
  const srv = createServer({ hub, env: { TRUST_PROXY: '1', API_RATE_LIMIT_PER_MINUTE: '3' }, keys, feed: createFeed({ hub, file: path.join(dir, 'data', 'feed.json') }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const hit = () => fetch(`${base}/api/stock`, { headers: { 'x-api-key': key } }).then((r) => r.status);
  assert.deepEqual([await hit(), await hit(), await hit(), await hit()].slice(3), [429]);
  for (let i = 0; i < 5200; i += 200) await Promise.all(Array.from({ length: 200 }, (_, j) => fetch(`${base}/api/media/x/image?s=y`, { headers: { 'x-forwarded-for': `10.${(i + j) >> 8}.${(i + j) & 255}.1` } }).then((r) => r.arrayBuffer())));
  assert.equal(await hit(), 429, 'still limited');
  srv.close();
});
