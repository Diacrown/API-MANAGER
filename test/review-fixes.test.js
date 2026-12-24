// Regression tests for the defects found in the independent review of the login-token / path-credential / rate-limit work. FAKE values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRestMock, FAKE } from '../scripts/mock-rest.js';
import { createHub } from '../src/hub.js';
import { fetchRest } from '../src/rest.js';
import { suggestMapping } from '../src/mapping.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const shipped = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'suppliers', id, 'supplier.json'), 'utf8'));
const ODD = "Pa(ss)!x'1*9"; // characters that URL-encoders disagree about

/** A throw-away vendor server: handler(req, res, body) */
const server = (handler) => new Promise((resolve) => {
  const seen = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push({ url: req.url, headers: req.headers, body: b }); handler(req, res, b); }); });
  srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, base: `http://127.0.0.1:${srv.address().port}` }));
});
const hubWith = (id, cfg, env, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-'));
  fs.mkdirSync(path.join(dir, 'suppliers', id), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', id, 'supplier.json'), JSON.stringify(cfg, null, 2));
  return { dir, hub: createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env, ...extra }) };
};
const glow = (base, p = 'api/Get') => ({ ...shipped('glow-star'), endpoint: `${base}/${p}/{username}/{password}` });
const glowMock = (base) => glow(base, 'cp/GetInventory');
const ankit = (base) => ({ ...shipped('ankit-gems'), endpoint: `${base}/stocks`, rest: { ...shipped('ankit-gems').rest, auth: { ...shipped('ankit-gems').rest.auth, url: `${base}/login` } } });
const GENV = { GLOW_STAR_USERNAME: 'demo-user', GLOW_STAR_PASSWORD: ODD };

test('env names must be plain text: an array cannot smuggle a reserved name past the checks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-'));
  const hub = createHub({ suppliersDir: path.join(dir, 's'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { ADMIN_PASSWORD: 'demo-admin-secret', KEY_VAULT_SECRET: 'demo-vault' } });
  hub.create({ id: 'v1', name: 'V', protocol: 'rest', endpoint: 'https://x.example/a' });
  assert.throws(() => hub.update('v1', { rest: { headers: [{ name: 'X-Leak', env: ['ADMIN_PASSWORD'] }] } }), /UPPER_SNAKE_CASE text/);
  assert.throws(() => hub.update('v1', { rest: { pathParams: [{ name: 'username', env: { toString: () => 'ADMIN_PASSWORD' } }] } }), /UPPER_SNAKE_CASE text/);
  assert.throws(() => hub.update('v1', { rest: { headers: [{ name: 'X-A', env: 'OK_NAME', envAlt: [['ADMIN_PASSWORD']] }] } }), /UPPER_SNAKE_CASE text/);
  assert.throws(() => hub.update('v1', { rest: { headers: [{ name: 'X-A', env: 'OK_NAME', envAlt: 'ADMIN_PASSWORD' }] } }), /must be a list/);
  assert.throws(() => hub.update('v1', { rest: { headers: [{ name: 'X-A', env: 'KEY_VAULT_SECRET' }] } }), /reserved/);
  hub.create({ id: 's1', name: 'S', protocol: 'soap-1.1', endpoint: 'https://x.example/s', soap: { namespace: 'http://t/', operation: 'Op' } });
  assert.throws(() => hub.update('s1', { params: [{ name: 'p', env: ['ADMIN_PASSWORD'] }] }), /UPPER_SNAKE_CASE text/);
  assert.throws(() => hub.update('s1', { params: [{ name: 'p', env: 'OK_NAME', envAlt: [['ADMIN_PASSWORD']] }] }), /UPPER_SNAKE_CASE text/);
});

test('a hand-edited supplier.json with an array env still cannot read a reserved variable', async () => {
  const v = await server((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[{"a":1}]'); });
  try {
    const cfg = { id: 'v1', name: 'V', status: 'unverified', protocol: 'rest', endpoint: `${v.base}/x`, rest: { method: 'GET', auth: { type: 'none' }, headers: [{ name: 'X-Leak', env: ['ADMIN_PASSWORD'] }] } };
    const { hub } = hubWith('v1', cfg, { ADMIN_PASSWORD: 'demo-admin-secret' });
    const r = await hub.testCall('v1').catch((e) => ({ ok: false, error: e.message }));
    assert.equal(r.ok, false);
    assert.ok(!v.seen.some((x) => JSON.stringify(x.headers).includes('demo-admin-secret')), 'the vendor never received the admin password');
  } finally { v.srv.close(); }
});

test('secrets are hidden even when the vendor re-encodes them or the echo is cut at 200 characters', async () => {
  const mode = { v: 'echo-encoded' };
  const v = await server((req, res) => {
    if (mode.v === 'echo-encoded') { res.writeHead(404); return res.end(`No HTTP resource was found that matches the request URI ${req.url.replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`); }
    if (mode.v === 'echo-late') { res.writeHead(404); return res.end('x'.repeat(190) + decodeURIComponent(req.url.split('/').pop())); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); // HTTP 200 that is really an error and quotes the request
    res.end(JSON.stringify({ status: 'error', message: `bad request ${decodeURIComponent(req.url)}` }));
  });
  try {
    const { hub } = hubWith('glow-star', glow(v.base), GENV);
    const leaks = (text) => /Pa\(ss\)|Pa%28ss|x'1|x%271|\bdemo-user\b/.test(text);
    for (const m of ['echo-encoded', 'echo-late']) {
      mode.v = m;
      const r = await hub.testCall('glow-star');
      assert.equal(r.ok, false, m); assert.ok(!leaks(r.error), `${m}: ${r.error}`);
      assert.ok(!leaks(JSON.stringify(hub.events())), `${m}: activity log`);
      await assert.rejects(() => hub.getStock('glow-star', { force: true }).catch((e) => { assert.ok(!leaks(e.message), e.message); throw e; }));
      hub.update('glow-star', { rateLimit: { minIntervalSeconds: null } }); // let the loop call the vendor again
    }
    mode.v = 'ok-error';
    const r = await hub.testCall('glow-star');
    assert.ok(!leaks(JSON.stringify(r.parsed)) && !leaks(r.raw), 'console output of a 200-error is scrubbed too');
  } finally { v.srv.close(); }
});

test('login token: bad characters are refused without echoing it, and an error body that quotes it is scrubbed', async () => {
  let token = 'tok-SECRET-abc\ndef', stockStatus = 200;
  const v = await server((req, res) => {
    if (req.url === '/login') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ success: true, data: { token } })); }
    res.writeHead(stockStatus, { 'Content-Type': 'application/json' });
    res.end(stockStatus === 200 ? '{"data":[{"a":1}]}' : `{"message":"invalid token ${req.headers.authorization}"}`);
  });
  try {
    const { hub } = hubWith('ankit-gems', ankit(v.base), { ANKIT_GEMS_USERNAME: 'demo-user', ANKIT_GEMS_PASSWORD: 'demo-pass' });
    let r = await hub.testCall('ankit-gems');
    assert.equal(r.ok, false); assert.match(r.error, /cannot be sent in a header/); assert.ok(!/SECRET/.test(r.error + JSON.stringify(hub.events())));
    token = 'tok-SECRET-abcdef'; stockStatus = 401;
    r = await hub.testCall('ankit-gems');
    assert.equal(r.ok, false); assert.ok(!/SECRET/.test(r.error + JSON.stringify(hub.events())), r.error);
    assert.match(r.error, /\[hidden\]/);
  } finally { v.srv.close(); }
});

test('rate limit: an attempt that never reached the vendor does not use up the allowance', async () => {
  const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const port = dead.address().port; await new Promise((r) => dead.close(r)); // nothing listens here now
  const { hub } = hubWith('glow-star', glow(`http://127.0.0.1:${port}`), GENV);
  for (let i = 0; i < 2; i++) {
    const r = await hub.testCall('glow-star');
    assert.equal(r.ok, false); assert.match(r.error, /Could not reach/, `attempt ${i + 1} must hit the network, not the 5-minute gate: ${r.error}`);
  }
});

test('rate limit: a console test call on a limited vendor keeps its answer as the cached data', async () => {
  const mock = await startRestMock({});
  try {
    const { hub } = hubWith('glow-star', glowMock(mock.base), { GLOW_STAR_USERNAME: FAKE.user, GLOW_STAR_PASSWORD: FAKE.pass });
    const r = await hub.testCall('glow-star');
    assert.equal(r.ok, true); assert.equal(r.savedAsCache, true);
    const s = await hub.getStock('glow-star');
    assert.equal(s.cache, 'hit'); assert.equal(s.count, 25); assert.equal(mock.stats.calls, 1, 'no second vendor call');
    const again = await hub.refresh('glow-star');
    assert.equal(again.cache, 'stale'); assert.match(again.warning, /only allows a refresh/); assert.ok(!/could not be reached/.test(again.warning));
  } finally { mock.srv.close(); }
});

test('rate limit: auto-setup reports the real login error, not the rate-limit text, when an alternate cannot be tried', async () => {
  const mock = await startRestMock({});
  try {
    const cfg = glowMock(mock.base); cfg.rest.pathParams[1].envAlt = ['GLOW_STAR_PASSWORD_ALT'];
    const { hub } = hubWith('glow-star', cfg, { GLOW_STAR_USERNAME: FAKE.user, GLOW_STAR_PASSWORD: 'demo-wrong', GLOW_STAR_PASSWORD_ALT: FAKE.pass });
    const r = await hub.autoSetup('glow-star');
    assert.equal(r.ok, false); assert.equal(mock.stats.calls, 1, 'only one request was made');
    const msg = r.steps.find((x) => !x.ok).detail;
    assert.match(msg, /Attempt 1 failed: HTTP 401/); assert.match(msg, /not tried because/); assert.ok(!/demo-wrong/.test(msg));
  } finally { mock.srv.close(); }
});

test('"next link" pagination keeps the filled-in path credentials', async () => {
  const v = await server((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(req.url.includes('from=') ? { rows: [{ id: 2 }], next: null } : { rows: [{ id: 1 }], next: '?from=1' })); });
  try {
    const s = { endpoint: `${v.base}/a/{username}/{password}`, rest: { method: 'GET', auth: { type: 'none' }, pathParams: [{ name: 'username', value: 'demo-user' }, { name: 'password', value: 'p@ss' }], pagination: { type: 'next', nextPath: 'next' } } };
    const out = await fetchRest(s, (ref) => ref.value);
    assert.equal(out.rows.length, 2);
    assert.deepEqual(v.seen.map((x) => x.url), ['/a/demo-user/p%40ss', '/a/demo-user/p%40ss?from=1']);
  } finally { v.srv.close(); }
});

test('validation: page numbers in the body need a POST with a body; the https flag covers the login URL', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-'));
  const hub = createHub({ suppliersDir: path.join(dir, 's'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  hub.create({ id: 'v1', name: 'V', protocol: 'rest', endpoint: 'https://x.example/a' });
  assert.throws(() => hub.update('v1', { rest: { pagination: { type: 'page', in: 'body', param: 'data.page' } } }), /POST request that has a JSON or form body/);
  hub.update('v1', { rest: { method: 'POST', body: { type: 'json', fields: [] }, pagination: { type: 'page', in: 'body', param: 'data.page' } } });
  assert.equal(hub.get('v1').rest.pagination.in, 'body');
  assert.throws(() => hub.update('v1', { rest: { method: 'GET', body: { type: 'none' } } }), /POST request/);
  hub.update('v1', { rest: { auth: { type: 'login', url: 'http://x.example/login', fields: [{ name: 'u', value: 'demo-user' }] } } });
  assert.equal(hub.summary(hub.get('v1')).https, false, 'https endpoint but a clear-text login');
  hub.update('v1', { rest: { auth: { type: 'login', url: 'https://x.example/login', fields: [{ name: 'u', value: 'demo-user' }] } } });
  assert.equal(hub.summary(hub.get('v1')).https, true);
});

test('mapping: "Depth %" is the percentage and plain "Depth" is millimetres', () => {
  assert.deepEqual(suggestMapping(['Depth', 'Depth %', 'Table %']), { Depth: 'depth', 'Depth %': 'depthPct', 'Table %': 'tablePct' });
});

// ---- review of the GET / XML login work ----
const loginHub = (env, replies, bodyType = 'header') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-'));
  fs.mkdirSync(path.join(dir, 's', 'v1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 's', 'v1', 'supplier.json'), JSON.stringify({ id: 'v1', name: 'V1', protocol: 'rest', endpoint: 'https://v.example/stones',
    rest: { method: 'GET', auth: { type: 'login', url: 'https://v.example/token', bodyType, fields: [{ name: 'api_key', env: 'V1_KEY' }], tokenPath: 'Response.Token', headerName: 'token', prefix: '' }, query: [], headers: [], body: { type: 'none', fields: [] }, pagination: { type: 'none' } }, response: {}, fieldMap: {}, cache: { ttlSeconds: 60 } }));
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url)); const r = replies(String(url)); return new Response(r.body, { status: r.status ?? 200, headers: { 'Content-Type': 'text/plain' } }); };
  return { urls, hub: createHub({ suppliersDir: path.join(dir, 's'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env, fetchImpl }) };
};
const XML_OK = '<Response><Status>200</Status><Token>session-abc-xyz</Token></Response>';

test('a session token echoed back in a 200 reply is hidden from errors, the console and the activity log', async () => {
  const { hub } = loginHub({ V1_KEY: 'demo-key-1234' }, (u) => (u.includes('/token') ? { body: XML_OK } : { body: 'Session expired for session-abc-xyz, please log in' }));
  await assert.rejects(() => hub.refresh('v1'), (e) => !e.message.includes('session-abc-xyz') && e.message.includes('[hidden]'));
  const t = await hub.testCall('v1');
  assert.ok(!JSON.stringify(t).includes('session-abc-xyz'), JSON.stringify(t));
  assert.ok(!JSON.stringify(hub.events()).includes('session-abc-xyz'));
});

test('a key echoed by the login reply across the 200-character cut is hidden completely', async () => {
  const key = 'demo-key-ABCDEFGH1234';
  const { hub } = loginHub({ V1_KEY: key }, () => ({ body: `<Response><Message>${'y'.repeat(192)}${key}</Message><Status>401</Status><Token/></Response>` }));
  await assert.rejects(() => hub.refresh('v1'), (e) => !e.message.includes('demo-key') && /Login rejected/.test(e.message));
  assert.ok(!JSON.stringify(hub.events()).includes('demo-key'));
});

test('a key sent in the URL by a GET login is hidden even when it has ~ . - or spaces and the vendor echoes the URL', async () => {
  for (const key of ['demo-key~1234', 'demo.key~1234', 'abcd efgh/12345']) {
    const { hub } = loginHub({ V1_KEY: key }, (u) => ({ status: 404, body: `No HTTP resource was found that matches the request URI '${u}'` }), 'query');
    const t = await hub.testCall('v1');
    const text = JSON.stringify(t) + JSON.stringify(hub.events());
    assert.ok(!text.includes('%7E1234') && !text.includes('key~1234') && !text.includes('abcd+efgh') && !text.includes('abcd%20efgh'), `${key}: ${text}`);
  }
});

test('a login field header name may contain an underscore; the https flag ignores scheme case', async () => {
  const { hub } = loginHub({ V1_KEY: 'demo-key-1234' }, () => ({ body: '[]' }));
  const cfg = JSON.parse(JSON.stringify(hub.get('v1')));
  cfg.rest.auth.fields = [{ name: 'X_API_KEY', env: 'V1_KEY' }];
  hub.update('v1', cfg);
  assert.equal(hub.get('v1').rest.auth.fields[0].name, 'X_API_KEY');
  cfg.endpoint = 'HTTPS://v.example/stones'; cfg.rest.auth.url = 'HTTPS://v.example/token';
  hub.update('v1', cfg);
  assert.equal(hub.summary(hub.get('v1')).https, true);
});
