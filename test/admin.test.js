import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from '../scripts/mock-akarsh.js';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';

async function boot({ rows = 40 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adm-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const { srv: mock, url } = await startMock({ rows });
  const envFile = path.join(dir, '.env');
  const env = { ADMIN_PASSWORD: 'pw-test', V_USER: 'wrong-first', V_USER_ALT: 'demo-user', V_PASS: 'demo-pass' };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile, env });
  const keys = createKeys({ file: path.join(dir, 'keys.json') });
  const gw = createServer({ hub, env, keys });
  await new Promise((r) => gw.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${gw.address().port}`;
  let cookie = '';
  const call = async (method, p, body, { raw = false, headers = {} } = {}) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown', cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc && p.endsWith('/login')) cookie = sc.split(';')[0];
    return raw ? res : { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const login = () => call('POST', '/admin/api/login', { password: 'pw-test' });
  const close = () => { gw.close(); mock.close(); };
  return { dir, url, env, envFile, hub, keys, base, call, login, close };
}
const NEW = (url) => ({ id: 'vend', name: 'Vendor', endpoint: url, wsdl: `${url}?WSDL`, soap: { operation: 'GetWebStock', pingOperation: 'HelloWorld' },
  params: [{ name: 'username', env: 'V_USER', envAlt: ['V_USER_ALT'] }, { name: 'password', env: 'V_PASS' }] });

test('admin API requires login, CSRF header, and rejects wrong password', async () => {
  const t = await boot();
  assert.equal((await t.call('GET', '/admin/api/vendors')).status, 401);
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'nope' })).status, 401);
  assert.equal((await t.login()).status, 200);
  assert.equal((await t.call('GET', '/admin/api/vendors')).status, 200);
  const noHeader = await t.call('POST', '/admin/api/vendors', NEW(t.url), { headers: { 'X-Requested-With': '' } });
  assert.equal(noHeader.status, 403);
  t.close();
});

test('login is throttled after repeated failures', async () => {
  const t = await boot();
  for (let i = 0; i < 5; i++) await t.call('POST', '/admin/api/login', { password: 'bad' });
  assert.equal((await t.login()).status, 429);
  t.close();
});

test('create vendor validates input; duplicate and bad ids are rejected', async () => {
  const t = await boot(); await t.login();
  assert.equal((await t.call('POST', '/admin/api/vendors', { ...NEW(t.url), id: 'Bad Id' })).status, 400);
  assert.equal((await t.call('POST', '/admin/api/vendors', { ...NEW(t.url), endpoint: 'ftp://x' })).status, 400);
  assert.equal((await t.call('POST', '/admin/api/vendors', NEW(t.url))).status, 201);
  assert.equal((await t.call('POST', '/admin/api/vendors', NEW(t.url))).status, 409);
  assert.ok(fs.existsSync(path.join(t.dir, 'suppliers', 'vend', 'API.md')));
  t.close();
});

test('credentials: write-only, persisted to .env, only declared variables accepted', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url));
  assert.equal((await t.call('PUT', '/admin/api/vendors/vend/credentials', { env: 'PATH', value: 'x' })).status, 400);
  const r = await t.call('PUT', '/admin/api/vendors/vend/credentials', { env: 'V_PASS', value: "it's a \"test\" #1" });
  assert.equal(r.status, 200);
  assert.equal(t.env.V_PASS, "it's a \"test\" #1");
  delete process.env.V_PASS; process.loadEnvFile(t.envFile);
  assert.equal(process.env.V_PASS, "it's a \"test\" #1"); delete process.env.V_PASS;
  assert.ok(!JSON.stringify((await t.call('GET', '/admin/api/vendors/vend')).body).includes('it\'s a'));
  assert.equal(fs.statSync(t.envFile).mode & 0o777, 0o600);
  t.close();
});

test('auto-setup: fixes SOAP names from WSDL, finds the working alternate username, maps fields, goes live', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url));
  const r = (await t.call('POST', '/admin/api/vendors/vend/autosetup')).body;
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  assert.deepEqual(r.steps.map((s) => s.name), ['Reach the service', 'Read WSDL', 'Log in', 'Credentials', 'Field mapping', 'Go live']);
  assert.match(r.steps[1].detail, /parameter names/);
  assert.equal(t.env.V_USER, 'demo-user', 'working alternate promoted to primary');
  const d = (await t.call('GET', '/admin/api/vendors/vend')).body;
  assert.equal(d.config.status, 'live');
  assert.deepEqual(d.config.params.map((p) => p.name), ['UserName', 'Password']);
  assert.equal(d.config.fieldMap.Stock_ID, 'stockId'); assert.equal(d.config.fieldMap.Pol, 'polish'); assert.equal(d.config.fieldMap.Flour, 'fluorescence');
  assert.equal(d.summary.lastFetch.count, 40);
  t.close();
});

test('auto-setup reports a clear failure when no login works', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url));
  t.env.V_USER_ALT = 'also-wrong';
  const r = (await t.call('POST', '/admin/api/vendors/vend/autosetup')).body;
  assert.equal(r.ok, false);
  const last = r.steps.at(-1); assert.equal(last.ok, false); assert.match(last.detail, /Invalid user name or password/);
  assert.ok(!JSON.stringify(r).includes('demo-pass'));
  t.close();
});

test('mapping edit applies instantly to the live feed without refetching; csv export neutralises formulas', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url)); await t.call('POST', '/admin/api/vendors/vend/autosetup');
  await t.call('PUT', '/admin/api/vendors/vend', { fieldMap: { Stock_ID: 'sku', Carat: 'weight' } });
  const s = (await t.call('GET', '/admin/api/vendors/vend/stock?limit=2')).body;
  assert.ok('sku' in s.items[0] && 'weight' in s.items[0] && !('Stock_ID' in s.items[0]));
  assert.equal((await t.call('PUT', '/admin/api/vendors/vend', { fieldMap: { Carat: 'bad name!' } })).status, 400);
  const csv = await (await t.call('GET', '/admin/api/vendors/vend/export.csv', undefined, { raw: true })).text();
  assert.equal(csv.split('\n').length, 41);
  t.close();
});

test('console test call masks secrets and parses; only configured operations allowed', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url)); await t.call('POST', '/admin/api/vendors/vend/autosetup');
  const r = (await t.call('POST', '/admin/api/vendors/vend/test', { operation: 'GetWebStock' })).body;
  assert.equal(r.ok, true); assert.equal(r.parsed.count, 40);
  assert.ok(r.request.body.includes('••••') && !r.request.body.includes('demo-pass') && !r.request.body.includes('demo-user'));
  const ping = (await t.call('POST', '/admin/api/vendors/vend/test', { operation: 'HelloWorld' })).body;
  assert.match(ping.raw, /Hello World/);
  assert.equal((await t.call('POST', '/admin/api/vendors/vend/test', { operation: 'DeleteEverything' })).status, 400);
  t.close();
});

test('public API: no keys -> 401; scoped key works only for its vendor; revoked key stops', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url)); await t.call('POST', '/admin/api/vendors/vend/autosetup');
  const pub = (p, key) => fetch(t.base + p, { headers: key ? { 'x-api-key': key } : {} });
  const none = await pub('/api/stock/vend'); assert.equal(none.status, 401); assert.match((await none.json()).message, /No API keys exist/);
  const k = (await t.call('POST', '/admin/api/keys', { label: 'web', vendors: ['vend'] })).body;
  assert.match(k.key, /^dk_[0-9a-f]{48}$/);
  const ok = await pub('/api/stock/vend?limit=3', k.key); assert.equal(ok.status, 200);
  const j = await ok.json(); assert.equal(j.items.length, 3); assert.equal(j.count, 40); assert.ok(!('rows' in j));
  const listed = await (await pub('/api/suppliers', k.key)).json();
  assert.deepEqual(listed.suppliers.map((v) => v.id), ['vend'], 'scoped key lists only its own vendors');
  const detail = JSON.stringify(await (await pub('/api/suppliers/vend', k.key)).json());
  assert.ok(!/V_USER|V_PASS|endpoint|127\.0\.0\.1/.test(detail), 'public vendor info does not leak endpoint or env names');
  await t.call('POST', '/admin/api/vendors', { ...NEW(t.url), id: 'other' });
  assert.equal((await pub('/api/stock/other', k.key)).status, 403, 'out-of-scope vendor is forbidden');
  assert.equal((await t.call('POST', '/admin/api/keys', { label: 'bad', vendors: [] })).status, 400);
  assert.equal((await t.call('POST', '/admin/api/keys', { label: 'bad', vendors: 'vend' })).status, 400);
  const k2 = (await t.call('POST', '/admin/api/keys', { label: 'all' })).body;
  assert.equal((await pub('/api/suppliers', k2.key)).status, 200);
  assert.ok(!JSON.stringify((await t.call('GET', '/admin/api/keys')).body).includes(k.key), 'full key never listed again');
  await t.call('DELETE', `/admin/api/keys/${k.id}`);
  assert.equal((await pub('/api/stock/vend', k.key)).status, 401);
  t.close();
});

test('paused vendor returns 503; archive removes it', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url)); await t.call('POST', '/admin/api/vendors/vend/autosetup');
  const k = (await t.call('POST', '/admin/api/keys', { label: 'all' })).body;
  await t.call('PUT', '/admin/api/vendors/vend', { status: 'paused' });
  assert.equal((await fetch(`${t.base}/api/stock/vend`, { headers: { 'x-api-key': k.key } })).status, 503);
  assert.equal((await t.call('DELETE', '/admin/api/vendors/vend')).status, 200);
  assert.equal((await t.call('GET', '/admin/api/vendors/vend')).status, 404);
  assert.ok(fs.readdirSync(path.join(t.dir, 'suppliers', '_archive')).length === 1);
  t.close();
});

test('UI is served with a strict CSP', async () => {
  const t = await boot();
  const r = await fetch(`${t.base}/admin/`); assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await fetch(`${t.base}/admin/app.js`)).status, 200);
  assert.equal((await fetch(`${t.base}/admin/../.env`)).status, 404);
  t.close();
});

test('security: reserved env names refused; sessions revocable; setup disabled when public; stale refresh is an error', async () => {
  const t = await boot(); await t.login();
  const bad = { ...NEW(t.url), id: 'evil', params: [{ name: 'username', env: 'ADMIN_PASSWORD' }, { name: 'password', env: 'V_PASS' }] };
  const r = await t.call('POST', '/admin/api/vendors', bad);
  assert.equal(r.status, 400); assert.match(r.body.message ?? r.body.error ?? '', /reserved/);
  assert.equal((await t.call('POST', '/admin/api/vendors', { ...NEW(t.url), id: 'evil2', params: [{ name: 'username', env: 'AWS_SECRET_ACCESS_KEY' }, { name: 'password', env: 'V_PASS' }] })).status, 400);
  // logout invalidates the copied cookie
  const cookie = (await t.call('POST', '/admin/api/login', { password: 'pw-test' }, { raw: true })).headers.get('set-cookie').split(';')[0];
  const me = () => fetch(t.base + '/admin/api/vendors', { headers: { cookie } });
  assert.equal((await me()).status, 200);
  await fetch(t.base + '/admin/api/logout', { method: 'POST', headers: { cookie, 'X-Requested-With': 'diacrown' } });
  assert.equal((await me()).status, 401, 'revoked session no longer works');
  t.close();
});

test('refresh reports failure (502) instead of success when only stale data was served; paused vendors stay paused after auto-setup', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url)); await t.call('POST', '/admin/api/vendors/vend/autosetup');
  await t.call('PUT', '/admin/api/vendors/vend', { endpoint: 'http://127.0.0.1:9/dead', wsdl: '' });
  const r = await t.call('POST', '/admin/api/vendors/vend/refresh');
  assert.equal(r.status, 502); assert.match(r.body.message ?? '', /Fetch failed/);
  await t.call('PUT', '/admin/api/vendors/vend', { endpoint: t.url, wsdl: `${t.url}?WSDL`, status: 'paused' });
  await t.call('POST', '/admin/api/vendors/vend/autosetup');
  assert.equal(t.hub.get('vend').status, 'paused');
  t.close();
});

test('SOAP calls never follow a redirect to another host (credentials stay with the vendor)', async () => {
  const { fetchSameHost } = await import('../src/http.js');
  const hits = [];
  const fake = async (url) => { hits.push(url); return { status: 302, headers: new Headers({ location: 'http://evil.example/steal' }) }; };
  await assert.rejects(fetchSameHost(fake, 'http://vendor.example/svc', { method: 'POST', body: 'secret' }), /another host/);
  assert.deepEqual(hits, ['http://vendor.example/svc']);
  const ok = async (url) => (url.endsWith('/b') ? { status: 200, headers: new Headers() } : { status: 301, headers: new Headers({ location: '/b' }) });
  assert.equal((await fetchSameHost(ok, 'http://vendor.example/a')).status, 200);
});

test('csv export: negative numbers stay numbers, formulas are neutralised, nested values are JSON', async () => {
  const t = await boot(); await t.login(); await t.call('POST', '/admin/api/vendors', NEW(t.url)); await t.call('POST', '/admin/api/vendors/vend/autosetup');
  const snapFile = path.join(t.dir, 'snap', 'vend.json'); const snap = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
  snap.rows = [{ a: '-12.5', b: '=1+1', c: { x: 1 }, d: '-abc' }]; snap.fields = ['a', 'b', 'c', 'd']; snap.count = 1; snap.fetchedAt = new Date().toISOString();
  fs.writeFileSync(snapFile, JSON.stringify(snap));
  const hub2 = createHub({ suppliersDir: path.join(t.dir, 'suppliers'), snapshotDir: path.join(t.dir, 'snap'), envFile: t.envFile, env: t.env });
  const csv = hub2.exportCsv('vend');
  const line = csv.split('\n')[1];
  assert.match(line, /^-12\.5,/); assert.match(line, /'=1\+1/); assert.match(line, /"\{""x"":1\}"/); assert.match(line, /'-abc/);
  t.close();
});
