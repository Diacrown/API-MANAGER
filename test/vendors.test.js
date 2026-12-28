// Ankit Gems (login -> token -> POST) and Glow Star (login in the URL path, one request per 5 minutes), run against local mocks with FAKE credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRestMock, FAKE } from '../scripts/mock-rest.js';
import { createHub } from '../src/hub.js';
import { setPath } from '../src/rest.js';
import { suggestMapping } from '../src/mapping.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const shipped = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'suppliers', id, 'supplier.json'), 'utf8'));

async function rig(id, patch, env, { rows = 120, now } = {}) {
  const mock = await startRestMock({ rows });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
  const cfg = patch(shipped(id), mock.base);
  fs.mkdirSync(path.join(dir, 'suppliers', id), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', id, 'supplier.json'), JSON.stringify(cfg, null, 2));
  const mk = () => createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env, ...(now ? { now } : {}) });
  const hub = mk();
  return { mock, dir, hub, mk, close: () => mock.srv.close() };
}
const toAnkit = (c, base) => { c.endpoint = `${base}/auth/stocks`; c.rest.auth.url = `${base}/auth/login`; return c; };
const toGlow = (c, base) => { c.endpoint = `${base}/cp/GetInventory/{username}/{password}`; return c; };

test('shipped vendor folders load cleanly and name the right credentials', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
  const hub = createHub({ suppliersDir: path.join(ROOT, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  assert.deepEqual(hub.problems(), []);
  const names = (id) => hub.summary(hub.get(id)).credentials.map((c) => c.env).sort();
  assert.deepEqual(names('ankit-gems'), ['ANKIT_GEMS_PASSWORD', 'ANKIT_GEMS_USERNAME']);
  assert.deepEqual(names('glow-star'), ['GLOW_STAR_PASSWORD', 'GLOW_STAR_USERNAME']);
  assert.equal(hub.get('glow-star').rateLimit.minIntervalSeconds, 300);
  for (const id of ['ankit-gems', 'glow-star']) { assert.ok(fs.existsSync(path.join(ROOT, 'suppliers', id, 'API.md'))); assert.ok(fs.readdirSync(path.join(ROOT, 'suppliers', id, 'source')).some((f) => f.endsWith('.pdf'))); }
});

test('Ankit Gems: logs in, uses the token, sends {"data":{}}, never leaks the token', async () => {
  const t = await rig('ankit-gems', toAnkit, { ANKIT_GEMS_USERNAME: FAKE.user, ANKIT_GEMS_PASSWORD: FAKE.pass });
  try {
    const r = await t.hub.autoSetup('ankit-gems');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal(t.hub.get('ankit-gems').status, 'live');
    const s = await t.hub.getStock('ankit-gems', { limit: 5 });
    assert.equal(s.count, 120); assert.ok('stockId' in s.items[0], 'auto-mapped stock_no -> stockId');
    assert.deepEqual(t.mock.stats.bodies[0], { data: {} }, 'un-paged request body is exactly {"data":{}}');
    assert.equal(t.mock.stats.logins, 1, 'one login for the whole fetch');
    const everything = JSON.stringify(t.hub.events()) + fs.readdirSync(path.join(t.dir, 'snap')).map((f) => fs.readFileSync(path.join(t.dir, 'snap', f), 'utf8')).join('');
    assert.ok(!everything.includes(FAKE.sessionToken) && !everything.includes(FAKE.pass), 'token and password are not in the activity log or snapshot');
  } finally { t.close(); }
});

test('Ankit Gems: paging inside the JSON body (data.page / data.limit) merges every page; one login for all pages', async () => {
  const t = await rig('ankit-gems', toAnkit, { ANKIT_GEMS_USERNAME: FAKE.user, ANKIT_GEMS_PASSWORD: FAKE.pass });
  try {
    t.hub.update('ankit-gems', { rest: { pagination: { type: 'page', in: 'body', param: 'data.page', sizeParam: 'data.limit', size: 50, start: 1 } } });
    const r = await t.hub.autoSetup('ankit-gems');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal((await t.hub.getStock('ankit-gems', { limit: 1 })).count, 120);
    assert.deepEqual(t.mock.stats.bodies.map((b) => b.data.page), [1, 2, 3]);
    assert.ok(t.mock.stats.bodies.every((b) => b.data.limit === 50));
    assert.equal(t.mock.stats.logins, 1);
  } finally { t.close(); }
});

test('Ankit Gems: bad login says why; a reply without a token says where it looked', async () => {
  const t = await rig('ankit-gems', toAnkit, { ANKIT_GEMS_USERNAME: FAKE.user, ANKIT_GEMS_PASSWORD: 'wrong-pass' });
  try {
    const r = await t.hub.autoSetup('ankit-gems');
    assert.equal(r.ok, false); assert.match(JSON.stringify(r.steps), /Login rejected: Invalid credentials/);
    assert.equal(t.hub.get('ankit-gems').status, 'unverified');
  } finally { t.close(); }
  const t2 = await rig('ankit-gems', (c, base) => { toAnkit(c, base); c.rest.auth.url = `${base}/auth/login-nodata`; return c; }, { ANKIT_GEMS_USERNAME: FAKE.user, ANKIT_GEMS_PASSWORD: FAKE.pass });
  try { const r = await t2.hub.autoSetup('ankit-gems'); assert.match(JSON.stringify(r.steps), /no token was found at \\"data\.token\\"/); } finally { t2.close(); }
});

test('Ankit Gems: console preview shows both steps with secrets masked', async () => {
  const t = await rig('ankit-gems', toAnkit, { ANKIT_GEMS_USERNAME: FAKE.user, ANKIT_GEMS_PASSWORD: FAKE.pass });
  try {
    const r = await t.hub.testCall('ankit-gems');
    assert.equal(r.ok, true);
    assert.match(r.request.preview, /# 1\. log in/); assert.match(r.request.preview, /# 2\. fetch/); assert.match(r.request.preview, /Authorization: Bearer \*{8}/);
    assert.ok(!r.request.preview.includes(FAKE.pass) && !r.request.preview.includes(FAKE.user) && !r.request.preview.includes(FAKE.sessionToken) && !String(r.raw).includes(FAKE.sessionToken));
    assert.equal(r.parsed.count, 120);
  } finally { t.close(); }
});

test('Glow Star: login in the URL path is URL-encoded; fields map to net price / list price correctly', async () => {
  const t = await rig('glow-star', toGlow, { GLOW_STAR_USERNAME: FAKE.user, GLOW_STAR_PASSWORD: FAKE.oddPass });
  try {
    const r = await t.hub.autoSetup('glow-star');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.ok(t.mock.stats.paths[0].endsWith('/cp/GetInventory/demo-user/p%40ss%20w%2Ford%231%26x'), t.mock.stats.paths[0]);
    const fm = t.hub.get('glow-star').fieldMap;
    assert.equal(fm.Dcaret, 'pricePerCarat'); assert.equal(fm.NetDollar, 'totalPrice'); assert.equal(fm.Rap, 'rapPrice'); assert.equal(fm.TotalDepth, 'depthPct'); assert.equal(fm.Loat_NO, 'stockId'); assert.equal(fm.Weight, 'carat');
    const it = (await t.hub.getStock('glow-star', { limit: 1 })).items[0];
    assert.equal(it.pricePerCarat, 649); assert.ok(it.totalPrice > 0 && it.stockId && it.depth === 3.1 && it.depthPct === 60.8);
    const log = JSON.stringify(t.hub.events());
    assert.ok(!log.includes(FAKE.oddPass) && !log.includes('p%40ss'), 'the password never reaches the activity log');
  } finally { t.close(); }
});

test('Glow Star: the five-minute rule is enforced - extra refreshes make no vendor call and cached data is kept', async () => {
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const t = await rig('glow-star', toGlow, { GLOW_STAR_USERNAME: FAKE.user, GLOW_STAR_PASSWORD: FAKE.pass }, { now: () => clock });
  try {
    assert.equal((await t.hub.autoSetup('glow-star')).ok, true);
    assert.equal(t.mock.stats.calls, 1);
    clock += 60_000; // one minute later
    const again = await t.hub.refresh('glow-star');
    assert.equal(again.cache, 'stale'); assert.match(again.reason, /one request every 5 minutes/);
    assert.equal(again.count, 25, 'cached list is still served');
    assert.equal((await t.hub.testCall('glow-star')).ok, false, 'console test call is gated too');
    assert.equal(t.mock.stats.calls, 1, 'the vendor was not called again');
    // a restart does not reset the clock (it uses the saved snapshot time)
    const hub2 = t.mk(); assert.equal((await hub2.refresh('glow-star')).cache, 'stale'); assert.equal(t.mock.stats.calls, 1);
    clock += 5 * 60_000; // past the 5-minute mark
    const ok = await t.hub.refresh('glow-star');
    assert.equal(ok.cache, 'miss'); assert.equal(t.mock.stats.calls, 2);
  } finally { t.close(); }
});

test('validation: path credentials, login settings, unsafe names and reserved variables', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
  const hub = createHub({ suppliersDir: path.join(dir, 's'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  // placeholders get credential slots automatically on create
  hub.create({ id: 'path-vendor', name: 'P', protocol: 'rest', endpoint: 'https://x.example/api/Get/{username}/{password}' });
  const v = hub.get('path-vendor');
  assert.deepEqual(v.rest.pathParams.map((p) => [p.name, p.env]), [['username', 'PATH_VENDOR_USERNAME'], ['password', 'PATH_VENDOR_PASSWORD']]);
  assert.throws(() => hub.update('path-vendor', { endpoint: 'https://x.example/{token}/x' }), /no path credential named "token"/);
  assert.throws(() => hub.update('path-vendor', { endpoint: 'https://{username}.example/x' }), /may only be used in the path/);
  assert.throws(() => hub.update('path-vendor', { rest: { pathParams: [{ name: 'username', env: 'ADMIN_PASSWORD' }] } }), /reserved/);
  assert.throws(() => hub.update('path-vendor', { rateLimit: { minIntervalSeconds: -3 } }), /1-86400/);
  hub.update('path-vendor', { rateLimit: { minIntervalSeconds: 300 } }); assert.equal(hub.get('path-vendor').rateLimit.minIntervalSeconds, 300);
  hub.update('path-vendor', { rateLimit: { minIntervalSeconds: null } }); assert.equal('rateLimit' in hub.get('path-vendor'), false);
  // login auth
  const mk = (auth) => { hub.update('path-vendor', { endpoint: 'https://x.example/a', rest: { auth } }); return hub.get('path-vendor'); };
  assert.throws(() => mk({ type: 'login', url: 'not a url', fields: [{ name: 'u', env: 'X_USER' }] }), /Login URL/);
  assert.throws(() => mk({ type: 'login', url: 'https://x.example/l', fields: [] }), /1-6 fields/);
  assert.throws(() => mk({ type: 'login', url: 'https://x.example/l', fields: [{ name: '__proto__.admin', value: '1' }] }), /not an allowed name/);
  assert.throws(() => mk({ type: 'login', url: 'https://x.example/l', fields: [{ name: 'u', env: 'AWS_SECRET_ACCESS_KEY' }] }), /reserved/);
  assert.throws(() => mk({ type: 'login', url: 'https://x.example/l', fields: [{ name: 'u', env: 'X_USER' }], template: { constructor: 1 } }), /not an allowed key/);
  const ok = mk({ type: 'login', url: 'https://x.example/l', fields: [{ name: 'data.u', env: 'X_USER' }, { name: 'data.p', env: 'X_PASS' }], template: { data: {} } });
  assert.deepEqual([ok.rest.auth.tokenPath, ok.rest.auth.headerName, ok.rest.auth.prefix], ['data.token', 'Authorization', 'Bearer ']);
  assert.deepEqual(hub.summary(ok).credentials.map((c) => c.env).sort(), ['PATH_VENDOR_PASSWORD', 'PATH_VENDOR_USERNAME', 'X_PASS', 'X_USER']);
  // an edit that does not mention the template keeps it
  hub.update('path-vendor', { rest: { auth: { type: 'login', url: 'https://x.example/l2', fields: [{ name: 'data.u', env: 'X_USER' }] } } });
  assert.deepEqual(hub.get('path-vendor').rest.auth.template, { data: {} });
  // body template preserved across edits that omit it
  hub.update('path-vendor', { rest: { method: 'POST', body: { type: 'json', fields: [], template: { data: {} } } } });
  hub.update('path-vendor', { rest: { body: { type: 'json', fields: [{ name: 'data.q', value: '1' }] } } });
  assert.deepEqual(hub.get('path-vendor').rest.body.template, { data: {} });
});

test('setPath builds nested JSON and refuses prototype pollution', () => {
  assert.deepEqual(setPath({}, 'data.userName', 'x'), { data: { userName: 'x' } });
  assert.deepEqual(setPath({ data: {} }, 'data.page', 2), { data: { page: 2 } });
  for (const bad of ['__proto__.polluted', 'a.constructor.b', 'prototype']) assert.throws(() => setPath({}, bad, 1), /Invalid field path/);
  assert.equal({}.polluted, undefined);
});

test('mapping: real field names from the three supplier documents', () => {
  const ankit = suggestMapping(['srNo', 'FinishNo', 'packetNo', 'status', 'diamondImage', 'certificateImage', 'video', 'shape', 'carat', 'price', 'depthPer', 'tablePer', 'depth', 'certificateNo', 'keyToSymbol', 'crownAvg', 'pavillionDepth']);
  assert.equal(ankit.FinishNo, 'stockId'); assert.equal(ankit.depthPer, 'depthPct'); assert.equal(ankit.tablePer, 'tablePct');
  assert.ok(!('depth' in ankit), 'depth (mm) stays depth and is never confused with depth %');
  assert.equal(ankit.diamondImage, 'imageUrl'); assert.equal(ankit.certificateImage, 'certificateUrl'); assert.equal(ankit.crownAvg, 'crownAngle');
  // a vendor with both a list "Rate" and a "NetRate": the net one becomes the price
  assert.deepEqual(Object.entries(suggestMapping(['Rate', 'NET_RATE', 'NET_VALUE', 'DISC_PER'])).sort(), [['DISC_PER', 'discount'], ['NET_RATE', 'pricePerCarat'], ['NET_VALUE', 'totalPrice']]);
});

const toPaladiya = (c, base) => { c.endpoint = `${base}/pb/stones`; c.rest.auth.url = `${base}/pb/token`; return c; };

test('Paladiya: key in a request header -> XML token -> token header -> JSON list; maps RapNetPrice to the price', async () => {
  const t = await rig('paladiya', toPaladiya, { PALADIYA_API_KEY: FAKE.apiKey });
  try {
    assert.deepEqual(t.hub.problems(), []);
    const r = await t.hub.autoSetup('paladiya');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal(t.mock.stats.logins, 1);
    assert.equal(t.mock.stats.bodies[0].tokenHeader, FAKE.sessionToken, 'the token is sent as-is in the "token" header (no Bearer prefix)');
    const s = await t.hub.getStock('paladiya');
    assert.equal(s.count, 30);
    const it = s.items[0];
    assert.equal(it.pricePerCarat, 2012.5); assert.equal(it.discount, 42.5); assert.equal(it.rapPrice, 3500);
    assert.equal(it.stockId, 'PB-0'); assert.equal(it.depthPct, 64.9); assert.equal(it.tablePct, 58); assert.equal(it.depth, 3.88);
    assert.equal(it.imageUrl, 'https://example.invalid/i.jpg'); assert.equal(it.videoUrl, 'https://example.invalid/v.html'); assert.equal(it.inscription, 'GIA 1');
    const log = JSON.stringify(t.hub.events());
    assert.ok(!log.includes(FAKE.apiKey) && !log.includes(FAKE.sessionToken));
    const prev = (await t.hub.testCall('paladiya')).request.preview;
    assert.match(prev, /apiKey: \*{8}/); assert.match(prev, /token: \*{8}/); assert.ok(!prev.includes(FAKE.apiKey));
  } finally { t.close(); }
});

test('Paladiya: a rejected key shows the vendor\'s message from the XML reply', async () => {
  const t = await rig('paladiya', toPaladiya, { PALADIYA_API_KEY: 'demo-wrong-key' });
  try {
    const r = await t.hub.autoSetup('paladiya');
    assert.equal(r.ok, false);
    assert.match(JSON.stringify(r.steps), /Login rejected: Invalid API key/);
  } finally { t.close(); }
});

test('Paladiya folder loads cleanly with the right credential and warns about plain http', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
  const hub = createHub({ suppliersDir: path.join(ROOT, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  assert.deepEqual(hub.problems(), []);
  const s = hub.summary(hub.get('paladiya'));
  assert.deepEqual(s.credentials.map((c) => c.env), ['PALADIYA_API_KEY']); assert.equal(s.https, false);
  assert.ok(fs.existsSync(path.join(ROOT, 'suppliers', 'paladiya', 'API.md')));
});

test('Shree Krishna: SOAP call with only the Token; the JSON text inside the result element is parsed', async () => {
  const http = await import('node:http');
  const seen = [];
  const rowsJson = JSON.stringify({ MESSAGE: [{ ErrorMessage: 'Success', ErrorCode: '1', AlertTypeCode: '0' }], TABLE: Array.from({ length: 12 }, (_, i) => ({ StockNo: `SK${i}`, Shape: 'RD', Carat: 1 + i / 10, Color: 'F', Clarity: 'VS1', NetRate: 900 + i })) });
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      seen.push({ action: req.headers.soapaction, body: b });
      const ok = b.includes('<Token>demo-token</Token>');
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      res.end(`<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetSearchDiamondWithoutPrameters_JSONResponse xmlns="http://www.axoneinfotech.com/"><GetSearchDiamondWithoutPrameters_JSONResult>${esc(ok ? rowsJson : '[]')}</GetSearchDiamondWithoutPrameters_JSONResult></GetSearchDiamondWithoutPrameters_JSONResponse></soap:Body></soap:Envelope>`);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
    const cfg = shipped('shree-krishna'); cfg.endpoint = `${base}/ws.asmx`; delete cfg.wsdl;
    fs.mkdirSync(path.join(dir, 'suppliers', 'shree-krishna'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', 'shree-krishna', 'supplier.json'), JSON.stringify(cfg));
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { SHREE_KRISHNA_TOKEN: 'demo-token' } });
    const r = await hub.autoSetup('shree-krishna');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal(seen[0].action.replace(/"/g, ''), 'http://www.axoneinfotech.com/GetSearchDiamondWithoutPrameters_JSON');
    assert.match(seen[0].body, /<GetSearchDiamondWithoutPrameters_JSON xmlns="http:\/\/www\.axoneinfotech\.com\/"><Token>demo-token<\/Token>/);
    const s = await hub.getStock('shree-krishna');
    assert.equal(s.count, 12); assert.equal(s.items[0].pricePerCarat, 900); assert.equal(s.items[0].stockId, 'SK0');
    assert.ok(!JSON.stringify(hub.events()).includes('demo-token'));
  } finally { srv.close(); }
});

async function skServer(replyFor) {
  const http = await import('node:http');
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { const r = replyFor(b); res.writeHead(200, { 'Content-Type': r.type }); res.end(r.body); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, base: `http://127.0.0.1:${srv.address().port}` };
}
function skHub(base, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
  const cfg = shipped('shree-krishna'); cfg.endpoint = `${base}/ws.asmx`; delete cfg.wsdl;
  fs.mkdirSync(path.join(dir, 'suppliers', 'shree-krishna'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'shree-krishna', 'supplier.json'), JSON.stringify(cfg));
  return createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env });
}
const skTable = (n) => ({ MESSAGE: [{ ErrorMessage: 'Success', ErrorCode: '1', AlertTypeCode: '0' }], TABLE: Array.from({ length: n }, (_, i) => ({ STOCK_ID: `id-${i}`, StockNo: `SK${i}`, Shape: 'ROUND', Carat: 0.3 + i / 100, Color: 'D', Clarity: 'VS1', NetRate: 1000 + i })) });

test('Shree Krishna: a PLAIN JSON reply (no SOAP envelope) is read, and the stones come from TABLE not from the MESSAGE line', async () => {
  const { srv, base } = await skServer(() => ({ type: 'application/json', body: JSON.stringify(skTable(15)) }));
  try {
    const hub = skHub(base, { SHREE_KRISHNA_TOKEN: 'demo-token' });
    const r = await hub.autoSetup('shree-krishna');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    const s = await hub.getStock('shree-krishna');
    assert.equal(s.count, 15); assert.equal(s.items[0].stockId, 'SK0');
    assert.ok(!s.items.some((x) => 'ErrorMessage' in x), 'the status line must never become a stone');
  } finally { srv.close(); }
});

test('Shree Krishna: a rejected token shows the vendor message, not "0 stones" and not the token', async () => {
  const bad = { MESSAGE: [{ ErrorMessage: 'Invalid token', ErrorCode: '0', AlertTypeCode: '0' }], TABLE: [] };
  const { srv, base } = await skServer(() => ({ type: 'application/json', body: JSON.stringify(bad) }));
  try {
    const hub = skHub(base, { SHREE_KRISHNA_TOKEN: 'demo-token' });
    const r = await hub.autoSetup('shree-krishna');
    assert.equal(r.ok, false);
    const text = JSON.stringify(r);
    assert.match(text, /Invalid token/); assert.ok(!text.includes('demo-token'));
  } finally { srv.close(); }
});

test('SOAP reply that is not JSON, XML or a SOAP envelope still fails with a clear message', async () => {
  const { srv, base } = await skServer(() => ({ type: 'text/html', body: '<html>gateway error</html>' }));
  try {
    const hub = skHub(base, { SHREE_KRISHNA_TOKEN: 'demo-token' });
    const r = await hub.autoSetup('shree-krishna');
    assert.equal(r.ok, false); assert.match(JSON.stringify(r), /No GetSearchDiamondWithoutPrameters_JSONResponse|not XML|gateway/);
  } finally { srv.close(); }
});

test('Shree Krishna folder loads cleanly, names only the token, keeps the vendor documents', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
  const hub = createHub({ suppliersDir: path.join(ROOT, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  assert.deepEqual(hub.problems(), []);
  assert.deepEqual(hub.summary(hub.get('shree-krishna')).credentials.map((c) => c.env), ['SHREE_KRISHNA_TOKEN']);
  for (const f of ['SKE_Stock_API_Help.pdf', 'webservice.wsdl.xml']) assert.ok(fs.existsSync(path.join(ROOT, 'suppliers', 'shree-krishna', 'source', f)));
});

test('Bhavna Gems: the access key inside the address is filled in from the credential, URL-encoded, and kept out of logs', async () => {
  const http = await import('node:http');
  const seen = [];
  const srv = http.createServer((req, res) => { seen.push(req.url); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'ok', data: Array.from({ length: 5 }, (_, i) => ({ stock_id: `B${i}`, carat: 1, rate: 500 })) })); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
    const cfg = shipped('bhavna-gems'); cfg.endpoint = `http://127.0.0.1:${srv.address().port}/api/v1/getstone/{key}`;
    fs.mkdirSync(path.join(dir, 'suppliers', 'bhavna-gems'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', 'bhavna-gems', 'supplier.json'), JSON.stringify(cfg));
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { BHAVNA_GEMS_KEY: 'demo/key 1&x' } });
    assert.deepEqual(hub.problems(), []);
    assert.deepEqual(hub.summary(hub.get('bhavna-gems')).credentials.map((c) => c.env), ['BHAVNA_GEMS_KEY']);
    const r = await hub.autoSetup('bhavna-gems');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal(seen[0], '/api/v1/getstone/demo%2Fkey%201%26x');
    assert.equal((await hub.getStock('bhavna-gems')).count, 5);
    assert.ok(!JSON.stringify(hub.events()).includes('demo/key'));
    const prev = (await hub.testCall('bhavna-gems')).request.preview;
    assert.ok(!prev.includes('demo') && prev.includes('********'), prev);
  } finally { srv.close(); }
});

const toSunDiam = (c, base) => { c.endpoint = `${base}/sd/StockList`; c.rest.auth.url = `${base}/sd/token`; return c; };

test('Sun Diam: form login with a fixed grant_type, Bearer token, dt date; maps Cts / Purity / PacketNo / StnStatus', async () => {
  const t = await rig('sun-diam', toSunDiam, { SUN_DIAM_USERNAME: FAKE.user, SUN_DIAM_PASSWORD: FAKE.pass });
  try {
    assert.deepEqual(t.hub.problems(), []);
    const r = await t.hub.autoSetup('sun-diam');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal(t.mock.stats.logins, 1);
    const login = t.mock.stats.bodies.find((b) => b.form);
    assert.deepEqual(login.form, { username: FAKE.user, password: FAKE.pass, grant_type: 'password' });
    assert.match(login.contentType, /x-www-form-urlencoded/);
    const call = t.mock.stats.bodies.find((b) => b.dt);
    assert.equal(call.dt, '2000-01-01 00:00:00'); assert.equal(call.auth, `Bearer ${FAKE.sessionToken}`);
    const s = await t.hub.getStock('sun-diam');
    assert.equal(s.count, 40);
    const it = s.items[0];
    assert.equal(it.stockId, 'SD-0'); assert.equal(it.status, 'Available'); assert.equal(it.clarity, 'VVS1'); assert.equal(it.color, 'E'); assert.equal(it.cut, 'EX'); assert.equal(it.shape, 'ROUND');
    assert.ok(typeof it.carat === 'number' && it.carat > 0);
    const log = JSON.stringify(t.hub.events());
    assert.ok(!log.includes(FAKE.sessionToken) && !log.includes(FAKE.pass));
    const prev = (await t.hub.testCall('sun-diam')).request.preview;
    assert.ok(!prev.includes(FAKE.pass) && !prev.includes(FAKE.user) && prev.includes('grant_type=password'), prev);
  } finally { t.close(); }
});

test('Sun Diam: wrong password shows the vendor\'s message, not the password', async () => {
  const t = await rig('sun-diam', toSunDiam, { SUN_DIAM_USERNAME: FAKE.user, SUN_DIAM_PASSWORD: 'demo-wrong-pass' });
  try {
    const r = await t.hub.autoSetup('sun-diam');
    assert.equal(r.ok, false);
    const text = JSON.stringify(r.steps);
    assert.match(text, /incorrect|400|rejected|login/i);
    assert.ok(!text.includes('demo-wrong-pass'));
  } finally { t.close(); }
});

test('Sun Diam folder loads cleanly, names only username + password, keeps the vendor PDF', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
  const hub = createHub({ suppliersDir: path.join(ROOT, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  assert.deepEqual(hub.problems(), []);
  assert.deepEqual(hub.summary(hub.get('sun-diam')).credentials.map((c) => c.env).sort(), ['SUN_DIAM_PASSWORD', 'SUN_DIAM_USERNAME']);
  assert.ok(fs.existsSync(path.join(ROOT, 'suppliers', 'sun-diam', 'source', 'DTrade_SUN_StockList_API.pdf')));
});

test('every shipped vendor has setup steps (credentials + live are checked automatically); edits keep them and bad steps are refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ven-'));
  const sup = path.join(dir, 'suppliers'); fs.cpSync(path.join(ROOT, 'suppliers'), sup, { recursive: true });
  const hub = createHub({ suppliersDir: sup, snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  for (const v of hub.list()) {
    assert.ok(v.setup.length >= 3, `${v.id} has no setup steps`);
    assert.ok(v.setup.some((x) => x.check === 'live') && (!hub.summary(hub.get(v.id)).credentials.length || v.setup.some((x) => x.check === 'credentials')), `${v.id} lacks the automatic steps`);
    assert.ok(v.setup.every((x) => x.text.length <= 500));
  }
  const cfg = JSON.parse(JSON.stringify(hub.get('paladiya')));
  hub.update('paladiya', { ...cfg, name: 'Paladiya Renamed' });
  assert.equal(hub.get('paladiya').setup.length, cfg.setup.length, 'a normal edit must not drop the steps');
  assert.throws(() => hub.update('paladiya', { ...cfg, setup: [{ text: 'x', check: 'bogus' }] }), /check must be/);
  assert.throws(() => hub.update('paladiya', { ...cfg, setup: [{ text: '' }] }), /needs text/);
  assert.throws(() => hub.update('paladiya', { ...cfg, setup: 'nope' }), /list/);
  hub.update('paladiya', { ...cfg, setup: ['Plain text step', { text: 'Auto', check: 'live' }] });
  assert.deepEqual(hub.get('paladiya').setup, [{ text: 'Plain text step' }, { text: 'Auto', check: 'live' }]);
});

test('M Suresh: a no-login RapNet XML file is downloaded, stones found, RapNetPrice becomes the price', async () => {
  const t = await rig('m-suresh', (c, base) => { c.endpoint = `${base}/ms/feed.xml`; return c; }, {});
  try {
    assert.deepEqual(t.hub.problems(), []);
    assert.deepEqual(t.hub.summary(t.hub.get('m-suresh')).credentials, []);
    const r = await t.hub.autoSetup('m-suresh');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    const s = await t.hub.getStock('m-suresh');
    assert.equal(s.count, 25);
    const it = s.items[0];
    assert.equal(it.stockId, 'MS-0'); assert.equal(it.shape, 'ROUND'); assert.equal(it.color, 'G'); assert.equal(it.clarity, 'VS1'); assert.equal(it.cut, 'EX');
    // XML delivers numbers as text; the feed turns the standard numeric columns into real numbers
    assert.strictEqual(it.pricePerCarat, 3900); assert.strictEqual(it.rapPrice, 6000); assert.strictEqual(it.discount, -35); assert.equal(it.lab, 'GIA');
    assert.equal(it.imageUrl, 'https://example.invalid/i.jpg?a=1&b=2'); assert.equal(it.videoUrl, 'https://example.invalid/v.html');
    assert.equal(typeof it.carat, 'number'); assert.ok(it.carat > 0);
    assert.equal(typeof it.certificateNo, 'string', 'certificate numbers stay text');
  } finally { t.close(); }
});

test('numbers as text: only plain numbers in the standard numeric columns become numbers; ids, certificates, currency text and long digits stay as sent', async () => {
  const csv = ['Stock #,Weight,RapNetPrice,Rapprice,Discount,Depth %,Certificate #,Color',
    '0012345,1.20,3900,6000,-35.5,62.4,2141234567,G',
    'A-7,"1,200",$4000,N/A,,61,0098765432,F',
    '0099,0.5,1234567890123456789,6000,+10,.5,5,E'].join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'num-'));
  fs.mkdirSync(path.join(dir, 's', 'n1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 's', 'n1', 'supplier.json'), JSON.stringify({ id: 'n1', name: 'N1', protocol: 'rest', endpoint: 'https://v.example/f.csv', rest: { method: 'GET', auth: { type: 'none' }, query: [], headers: [], body: { type: 'none', fields: [] }, pagination: { type: 'none' } }, response: {}, fieldMap: {}, cache: { ttlSeconds: 60 } }));
  const hub = createHub({ suppliersDir: path.join(dir, 's'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {}, fetchImpl: async () => new Response(csv, { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
  const r = await hub.autoSetup('n1');
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  const [a, b, c] = (await hub.getStock('n1')).items;
  assert.strictEqual(a.carat, 1.2); assert.strictEqual(a.pricePerCarat, 3900); assert.strictEqual(a.rapPrice, 6000); assert.strictEqual(a.discount, -35.5); assert.strictEqual(a.depthPct, 62.4);
  assert.strictEqual(a.stockId, '0012345'); assert.strictEqual(a.certificateNo, '2141234567'); assert.strictEqual(a.color, 'G');
  assert.strictEqual(b.carat, '1,200', 'a thousands comma is not a plain number'); assert.strictEqual(b.pricePerCarat, '$4000'); assert.strictEqual(b.rapPrice, 'N/A'); assert.strictEqual(b.discount, '');
  assert.strictEqual(b.certificateNo, '0098765432'); assert.strictEqual(b.depthPct, 61);
  assert.strictEqual(c.pricePerCarat, '1234567890123456789', '16+ digits would lose precision'); assert.strictEqual(c.discount, 10); assert.strictEqual(c.depthPct, 0.5); assert.strictEqual(c.stockId, '0099');
  // edge cases found in review: trailing zeros do not count as digits, tiny values and -0 are handled, nothing is silently turned into 0
  const csv2 = ['Weight,RapNetPrice,Rapprice,Discount', '100.0000000000000,1.500000000000000,0.0000001,-0.00', `0.${'0'.repeat(400)}1,0,00012,x`].join('\n');
  const hub2 = createHub({ suppliersDir: path.join(dir, 's'), snapshotDir: path.join(dir, 'snap2'), envFile: path.join(dir, '.env'), env: {}, fetchImpl: async () => new Response(csv2, { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
  assert.equal((await hub2.autoSetup('n1')).ok, true);
  const [d1, d2] = (await hub2.getStock('n1')).items;
  assert.strictEqual(d1.carat, 100); assert.strictEqual(d1.pricePerCarat, 1.5); assert.strictEqual(d1.rapPrice, '0.0000001', 'tiny values would print as 1e-7, so they stay as sent'); assert.ok(Object.is(d1.discount, 0), 'never -0');
  assert.strictEqual(d2.carat, `0.${'0'.repeat(400)}1`, 'must not underflow to 0'); assert.strictEqual(d2.pricePerCarat, 0); assert.strictEqual(d2.rapPrice, 12); assert.strictEqual(d2.discount, 'x');
  // the stored snapshot keeps exactly what the vendor sent
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'snap', 'n1.json'), 'utf8')).rows[0]['Weight'], '1.20');
});
