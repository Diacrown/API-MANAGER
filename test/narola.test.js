import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/hub.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(ROOT, 'suppliers', 'narola-diamonds', 'supplier.json');

test('Narola Diamonds: ships with credential NAMES only, an https endpoint without a query string, and passes validation', () => {
  const raw = fs.readFileSync(file, 'utf8'); const c = JSON.parse(raw);
  assert.equal(c.id, 'narola-diamonds'); assert.equal(c.status, 'unverified'); assert.equal(c.protocol, 'rest');
  assert.equal(c.endpoint, 'https://apichn.narola.in/admin/StockShare/StockShareAPIResult');
  assert.deepEqual(c.rest.query, [{ name: 'username', value: c.rest.query[0].value }, { name: 'Access_Key', env: 'NAROLA_ACCESS_KEY' }]); // the account name is built in; the access token is the only credential
  assert.match(c.rest.query[0].value, /^[A-Za-z][A-Za-z0-9_.]{2,30}$/, 'the built-in value must be a plain account name, never a token or key (no dashes, no long digit runs)');
  assert.ok(!/Access_Key=(?!<)[^\s&`]|username=(?!<)[^\s&`]|[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.test(raw + fs.readFileSync(path.join(ROOT, 'suppliers', 'narola-diamonds', 'API.md'), 'utf8')), 'no value may be stored');
  const hub = createHub({ suppliersDir: path.join(ROOT, 'suppliers'), snapshotDir: fs.mkdtempSync(path.join(os.tmpdir(), 'nar-')), envFile: path.join(os.tmpdir(), 'nar-none.env'), env: {} });
  assert.deepEqual(hub.problems().filter((p) => JSON.stringify(p).includes('narola')), []);
  assert.deepEqual(hub.summary(hub.get('narola-diamonds')).credentials.map((x) => x.env), ['NAROLA_ACCESS_KEY']);
});

test('Narola Diamonds: the built-in user name and the access token reach the vendor as query parameters (token URL-encoded), auto-setup goes live, the token is never logged', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: Array.from({ length: 6 }, (_, i) => ({ StockNo: `N${i}`, Shape: 'ROUND', Carat: 1 + i / 10, Color: 'F', Clarity: 'VS1', NetRate: 900 + i })) }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nar-'));
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8')); cfg.endpoint = `http://127.0.0.1:${srv.address().port}/admin/StockShare/StockShareAPIResult`;
    fs.mkdirSync(path.join(dir, 'suppliers', 'narola-diamonds'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', 'narola-diamonds', 'supplier.json'), JSON.stringify(cfg));
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { NAROLA_ACCESS_KEY: 'demo/key 1&x' } });
    const r = await hub.autoSetup('narola-diamonds');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    const u = new URL(`http://x${seen[0]}`);
    assert.equal(u.pathname, '/admin/StockShare/StockShareAPIResult');
    assert.equal(u.searchParams.get('username'), cfg.rest.query[0].value); assert.equal(u.searchParams.get('Access_Key'), 'demo/key 1&x');
    assert.match(seen[0], /Access_Key=demo%2Fkey(\+|%20)1%26x/);
    assert.equal(hub.get('narola-diamonds').status, 'live');
    assert.equal((await hub.getStock('narola-diamonds')).count, 6);
    const logs = JSON.stringify(hub.events());
    assert.ok(!logs.includes('demo/key') && !logs.includes('demo%2Fkey'), 'the token must not appear in the log');
    const prev = (await hub.testCall('narola-diamonds')).request.preview;
    assert.ok(!prev.includes('demo') && prev.includes('********'), prev);
  } finally { srv.close(); }
});

test('Narola Diamonds: a vendor error message instead of stock is not published', async () => {
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify([{ Status: 'Invalid access key' }])); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nar-'));
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8')); cfg.endpoint = `http://127.0.0.1:${srv.address().port}/x`;
    fs.mkdirSync(path.join(dir, 'suppliers', 'narola-diamonds'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', 'narola-diamonds', 'supplier.json'), JSON.stringify(cfg));
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { NAROLA_ACCESS_KEY: 'demo-key' } });
    const r = await hub.autoSetup('narola-diamonds');
    assert.equal(r.ok, false); assert.equal(hub.get('narola-diamonds').status, 'unverified');
  } finally { srv.close(); }
});
