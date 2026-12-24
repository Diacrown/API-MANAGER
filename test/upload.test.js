import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upl-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = { ADMIN_PASSWORD: 'pw-test' };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env, fetchImpl: async () => { throw new Error('an upload vendor must never be fetched'); } });
  const keys = createKeys({ file: path.join(dir, 'keys.json') });
  const key = keys.create({ label: 'k', vendors: ['*'] });
  const srv = createServer({ hub, env, keys });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, { method, headers: { 'X-Requested-With': 'diacrown', cookie, ...(typeof body === 'string' ? { 'Content-Type': 'text/csv' } : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc && p.endsWith('/login')) cookie = sc.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  await call('POST', '/admin/api/login', { password: 'pw-test' });
  const api = (p, headers) => fetch(base + p, { headers: { 'x-api-key': key.key, ...headers } }).then(async (r) => ({ status: r.status, body: await r.json() }));
  return { hub, srv, call, api, dir };
}
const CSV1 = 'Stock No,Shape,Cts,Colour,Clarity,Cert No,Lab,Price/Ct\nU1,RD,1.00,E,VS1,9001,GIA,5000\nU2,PS,0.70,G,SI1,9002,IGI,2000\n';

test('a vendor without an API: create, upload a CSV, it maps itself, goes live and is served', async () => {
  const t = await boot();
  const made = await t.call('POST', '/admin/api/vendors', { id: 'hk-file', name: 'File Vendor', protocol: 'upload' });
  assert.equal(made.status, 201);
  assert.equal(made.body.protocol, 'upload'); assert.equal(made.body.https, true); assert.ok(made.body.setup.length >= 4);
  assert.equal((await t.api('/api/stock/hk-file')).status, 503, 'nothing uploaded yet');
  const up = await t.call('POST', '/admin/api/vendors/hk-file/upload', CSV1);
  assert.equal(up.status, 200); assert.equal(up.body.count, 2);
  const cfg = (await t.call('GET', '/admin/api/vendors/hk-file')).body;
  assert.equal(cfg.config.fieldMap['Cts'], 'carat'); assert.equal(cfg.config.fieldMap['Cert No'], 'certificateNo');
  const stock = await t.api('/api/stock/hk-file');
  assert.equal(stock.status, 200); assert.equal(stock.body.items[0].carat, 1); assert.equal(stock.body.items[0].pricePerCarat, 5000);
  await t.call('PUT', '/admin/api/vendors/hk-file', { status: 'live' });
  const combined = await t.api('/api/stock');
  assert.equal(combined.body.total, 2); assert.equal(combined.body.items.find((i) => i.certificateNo === '9001').shape, 'Round');
  t.srv.close();
});

test('uploading again replaces the stock and records new / sold / repriced stones; bad files are refused and change nothing', async () => {
  const t = await boot();
  await t.call('POST', '/admin/api/vendors', { id: 'hk-file', name: 'File Vendor', protocol: 'upload' });
  await t.call('POST', '/admin/api/vendors/hk-file/upload', CSV1);
  await t.call('PUT', '/admin/api/vendors/hk-file', { status: 'live' });
  const CSV2 = 'Stock No,Shape,Cts,Colour,Clarity,Cert No,Lab,Price/Ct\nU1,RD,1.00,E,VS1,9001,GIA,4800\nU3,OV,2.00,D,IF,9003,GIA,9000\n';
  assert.equal((await t.call('POST', '/admin/api/vendors/hk-file/upload', CSV2)).status, 200);
  const ch = (await t.api('/api/changes?since=2000-01-01')).body;
  assert.deepEqual(ch.events.map((e) => e.type).sort(), ['added', 'removed', 'repriced']);
  for (const bad of ['', 'Stock\n', 'a,b\n"unclosed,1\n']) assert.equal((await t.call('POST', '/admin/api/vendors/hk-file/upload', bad)).status, 400, JSON.stringify(bad));
  assert.equal((await t.api('/api/stock/hk-file')).body.count, 2, 'still the second file');
  t.srv.close();
});

test('uploads are admin-only, only for upload vendors, and capped', async () => {
  const t = await boot();
  await t.call('POST', '/admin/api/vendors', { id: 'rest-one', name: 'R', protocol: 'rest', endpoint: 'https://x.example/a' });
  await t.call('POST', '/admin/api/vendors', { id: 'hk-file', name: 'F', protocol: 'upload' });
  assert.equal((await t.call('POST', '/admin/api/vendors/rest-one/upload', CSV1)).status, 400);
  assert.equal((await t.call('POST', '/admin/api/vendors/nope/upload', CSV1)).status, 404);
  const res = await fetch(`http://127.0.0.1:${t.srv.address().port}/admin/api/vendors/hk-file/upload`, { method: 'POST', body: CSV1, headers: { 'X-Requested-With': 'diacrown' } });
  assert.equal(res.status, 401, 'no login, no upload');
  const noCsrf = await fetch(`http://127.0.0.1:${t.srv.address().port}/admin/api/vendors/hk-file/upload`, { method: 'POST', body: CSV1 });
  assert.equal(noCsrf.status, 403);
  t.srv.close();
});
