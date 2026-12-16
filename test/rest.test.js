import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startRestMock, FAKE } from '../scripts/mock-rest.js';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';

async function boot(mockOpts) {
  const m = await startRestMock(mockOpts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = { ADMIN_PASSWORD: 'pw', R_TOKEN: FAKE.token, R_KEY: FAKE.apiKey, R_USER: FAKE.user, R_PASS: FAKE.pass };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env });
  const add = (id, endpointPath, rest, extra = {}) => hub.create({ id, name: id, protocol: 'rest', endpoint: m.base + endpointPath, rest, ...extra });
  return { m, hub, env, add, dir, close: () => m.srv.close() };
}
const bearer = { type: 'bearer', secret: { env: 'R_TOKEN' } };

test('bearer auth + page pagination fetches every page and stops on a short page', async () => {
  const t = await boot(); // 120 rows, 50 per page -> 3 pages
  t.add('pg', '/v1/page', { auth: bearer, pagination: { type: 'page', param: 'page', size: 50, sizeParam: 'size' } });
  const out = await t.hub.getStock('pg');
  assert.equal(out.count, 120); assert.equal(out.format, 'json');
  assert.equal(t.m.stats.calls, 3);
  assert.equal(t.m.stats.last.headers.authorization, `Bearer ${FAKE.token}`);
  assert.equal(t.hub.summary(t.hub.get('pg')).lastFetch.pages, 3);
  t.close();
});

test('offset pagination', async () => {
  const t = await boot();
  t.add('off', '/v1/offset', { auth: { type: 'header', name: 'X-API-Key', secret: { env: 'R_KEY' } }, pagination: { type: 'offset', param: 'offset', size: 50, sizeParam: 'limit' } });
  const out = await t.hub.getStock('off');
  assert.equal(out.count, 120); assert.equal(t.m.stats.last.headers['x-api-key'], FAKE.apiKey); t.close();
});

test('next-link pagination follows relative links; cursor pagination passes the token', async () => {
  const t = await boot();
  t.add('nx', '/v1/next', { auth: bearer, pagination: { type: 'next', nextPath: 'meta.next' } });
  assert.equal((await t.hub.getStock('nx')).count, 120);
  t.add('cu', '/v1/cursor', { auth: bearer, pagination: { type: 'next', nextPath: 'nextCursor', cursorParam: 'cursor' } });
  assert.equal((await t.hub.getStock('cu')).count, 120);
  t.close();
});

test('refuses a next link that points at another host (would leak credentials)', async () => {
  const t = await boot();
  t.add('ev', '/v1/next-evil', { auth: bearer, pagination: { type: 'next', nextPath: 'meta.next' } });
  await assert.rejects(t.hub.getStock('ev'), /another host.*refusing/);
  t.close();
});

test('refuses cross-host redirects, follows same-host ones', async () => {
  const t = await boot();
  t.add('away', '/v1/redirect-away', { auth: bearer });
  await assert.rejects(t.hub.getStock('away'), /redirected to another host \(evil\.invalid\)/);
  t.add('same', '/v1/redirect-same', { auth: bearer });
  assert.equal((await t.hub.getStock('same')).count, 50);
  t.close();
});

test('a vendor that ignores the page parameter does not produce duplicates or loop forever', async () => {
  const t = await boot();
  t.add('ig', '/v1/ignores-page', { auth: bearer, pagination: { type: 'page', param: 'page', size: 50 } });
  const out = await t.hub.getStock('ig');
  assert.equal(out.count, 50); assert.equal(t.m.stats.calls, 2);
  t.close();
});

test('max pages cap is reported as truncated', async () => {
  const t = await boot();
  t.add('cap', '/v1/page', { auth: bearer, pagination: { type: 'page', param: 'page', size: 50, sizeParam: 'size', maxPages: 2 } });
  await t.hub.getStock('cap');
  const lf = t.hub.summary(t.hub.get('cap')).lastFetch;
  assert.equal(lf.count, 100); assert.equal(lf.truncated, true); t.close();
});

test('auth styles: basic (CSV download), query-string key, XML, bare JSON array', async () => {
  const t = await boot();
  t.add('csv', '/v1/csv', { auth: { type: 'basic', user: { env: 'R_USER' }, pass: { env: 'R_PASS' } } });
  const csv = await t.hub.getStock('csv'); assert.equal(csv.format, 'csv'); assert.equal(csv.count, 30); assert.equal(csv.items[0].stock_no, 'RG1000');
  t.add('qk', '/v1/xml', { auth: { type: 'query', name: 'apikey', secret: { env: 'R_KEY' } } });
  const xml = await t.hub.getStock('qk'); assert.equal(xml.format, 'xml'); assert.equal(xml.count, 12); assert.match(t.m.stats.last.url, /apikey=demo-key/);
  t.add('arr', '/v1/array', { auth: bearer }); assert.equal((await t.hub.getStock('arr')).count, 7);
  t.close();
});

test('POST with a JSON login body, nested records found by recordPath', async () => {
  const t = await boot();
  t.add('post', '/v1/login', { method: 'POST', auth: { type: 'none' }, body: { type: 'json', fields: [{ name: 'user', env: 'R_USER' }, { name: 'password', env: 'R_PASS' }] } }, { response: { recordPath: 'result.stones' } });
  const out = await t.hub.getStock('post'); assert.equal(out.count, 10);
  t.close();
});

test('clear errors: HTML login page, 401, 500, unreachable host', async () => {
  const t = await boot();
  t.add('html', '/v1/html', { auth: bearer }); await assert.rejects(t.hub.getStock('html'), /web page instead of data/);
  t.env.R_TOKEN = 'wrong'; t.add('bad', '/v1/page', { auth: bearer }); await assert.rejects(t.hub.getStock('bad'), /HTTP 401 - login\/key rejected/);
  t.env.R_TOKEN = FAKE.token; t.add('boom', '/v1/slow-fail', { auth: bearer }); await assert.rejects(t.hub.getStock('boom'), /HTTP 500/);
  t.close();
  const t2 = await boot(); t2.add('gone', '/v1/page', { auth: bearer }); const base = t2.m.base; t2.close();
  await new Promise((r) => setTimeout(r, 50));
  await assert.rejects(t2.hub.getStock('gone'), /Could not reach/);
  assert.ok(base);
});

test('auto-setup: tries the alternate token, detects JSON, flags a suspicious page size, goes live', async () => {
  const t = await boot({ rows: 50, pageSize: 50 });
  t.env.R_TOKEN = 'first-guess-wrong'; t.env.R_TOKEN_ALT = FAKE.token;
  t.add('auto', '/v1/page', { auth: { type: 'bearer', secret: { env: 'R_TOKEN', envAlt: ['R_TOKEN_ALT'] } }, query: [{ name: 'size', value: '50' }] });
  const r = await t.hub.autoSetup('auto');
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  assert.equal(t.env.R_TOKEN, FAKE.token, 'working alternate promoted');
  const names = r.steps.map((s) => s.name);
  assert.ok(names.includes('Credentials') && names.includes('Pagination check') && names.includes('Field mapping') && names.includes('Go live'));
  assert.equal(r.steps.find((s) => s.name === 'Pagination check').warn, true);
  const c = t.hub.get('auto'); assert.equal(c.status, 'live'); assert.equal(c.fieldMap.stock_no, 'stockId'); assert.equal(c.fieldMap.weight, 'carat'); assert.equal(c.fieldMap.colour, 'color');
  t.close();
});

test('auto-setup failure is explained and never echoes secrets', async () => {
  const t = await boot();
  t.env.R_TOKEN = 'nope-1'; t.add('fail', '/v1/page', { auth: bearer });
  const r = await t.hub.autoSetup('fail');
  assert.equal(r.ok, false); assert.match(r.steps.at(-1).detail, /HTTP 401/);
  assert.ok(!JSON.stringify(r).includes('nope-1')); t.close();
});

test('console test call: first page only, secrets masked in the request preview', async () => {
  const t = await boot();
  t.add('con', '/v1/page', { auth: bearer, pagination: { type: 'page', param: 'page', size: 50, sizeParam: 'size' } });
  const r = await t.hub.testCall('con');
  assert.equal(r.ok, true); assert.equal(r.status, 200); assert.equal(r.parsed.count, 50); assert.equal(r.paged, true);
  assert.match(r.request.preview, /Authorization: Bearer \*{8}/); assert.ok(!r.request.preview.includes(FAKE.token));
  assert.equal(t.m.stats.calls, 1);
  t.add('conh', '/v1/html', { auth: bearer });
  const h = await t.hub.testCall('conh'); assert.equal(h.ok, true); assert.match(h.parsed.error, /web page/); assert.match(h.raw, /Please log in/);
  t.close();
});

test('validation: bad header names, blocked headers, bad pagination, bad auth are rejected', async () => {
  const t = await boot();
  try {
    const bad = (rest) => assert.throws(() => t.add(`v${Math.random().toString(36).slice(2, 8)}`, '/v1/page', rest), /invalid|not an allowed|must be|needs|required|missing/i);
    bad({ headers: [{ name: 'Bad Header!', value: 'x' }] });
    bad({ headers: [{ name: 'Host', value: 'evil' }] });
    bad({ auth: { type: 'ldap' } });
    bad({ auth: { type: 'header' } });
    bad({ pagination: { type: 'next' } });
    bad({ pagination: { type: 'page', maxPages: 99999 } });
    bad({ method: 'DELETE' });
    // on creation a missing bearer secret gets a default variable name (by design) ...
    t.add('dflt', '/v1/page', { auth: { type: 'bearer' } });
    assert.equal(t.hub.get('dflt').rest.auth.secret.env, 'DFLT_TOKEN');
    // ... but an explicit edit with no secret is rejected
    assert.throws(() => t.hub.update('dflt', { rest: { auth: { type: 'bearer' } } }), /Token is missing/);
    // protocol cannot be smuggled in through an update
    assert.equal(t.hub.update('dflt', { protocol: 'soap-1.1', name: 'renamed' }).protocol, 'rest');
  } finally { t.close(); }
});

test('gateway serves a REST vendor exactly like a SOAP one (same shape, key auth, pagination)', async () => {
  const t = await boot();
  t.add('web', '/v1/offset', { auth: bearer, pagination: { type: 'offset', size: 50, sizeParam: 'limit' } }, { fieldMap: { stock_no: 'stockId' } });
  const keys = createKeys({ file: path.join(t.dir, 'keys.json') }); const k = keys.create({ label: 't' });
  const gw = createServer({ hub: t.hub, env: t.env, keys }); await new Promise((r) => gw.listen(0, '127.0.0.1', r));
  const j = await (await fetch(`http://127.0.0.1:${gw.address().port}/api/stock/web?limit=3&offset=1`, { headers: { 'x-api-key': k.key } })).json();
  assert.equal(j.count, 120); assert.equal(j.items.length, 3); assert.equal(j.items[0].stockId, 'RG1001');
  gw.close(); t.close();
});

test('SOAP-only operations are refused cleanly for REST vendors', async () => {
  const t = await boot(); t.add('r1', '/v1/page', { auth: bearer });
  await assert.rejects(t.hub.inspect('r1'), /only applies to SOAP/); t.close();
});
