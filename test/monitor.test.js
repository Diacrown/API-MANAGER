import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMonitor, safeWebhook, isPrivateIp, checkedLookup } from '../src/monitor.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';
import { createHub } from '../src/hub.js';

// A fake hub: two live vendors, one with a schedule. The test controls what a refresh returns.
function fixture({ env = {}, results = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-'));
  let t = Date.parse('2030-01-01T00:00:00Z');
  const logs = [], calls = [], sent = [];
  const vendors = [
    { id: 'alpha', name: 'Alpha', status: 'live', schedule: { everyMinutes: 30 }, lastFetch: null, rateLimitSeconds: null },
    { id: 'beta', name: 'Beta', status: 'live', schedule: null, lastFetch: null },
    { id: 'gamma', name: 'Gamma', status: 'paused', schedule: { everyMinutes: 30 }, lastFetch: null },
  ];
  const hub = { list: () => vendors, log: (e) => logs.push(e), refresh: async (id) => { calls.push(id); const r = results.shift(); if (r instanceof Error) throw r; return r; } };
  const webhookPost = async (url, body) => { sent.push({ url: String(url), body }); };
  const e = { ALERT_WEBHOOK_URL: 'https://hooks.example.com/services/SECRET-PATH-123', ...env };
  const m = createMonitor({ hub, env: e, file: path.join(dir, 'monitor.json'), envFile: path.join(dir, '.env'), webhookPost, fetchImpl: async () => ({ ok: true, status: 200 }), now: () => t });
  return { m, vendors, calls, sent, logs, dir, env: e, advance: (min) => { t += min * 60_000; } };
}
const ok = (count) => ({ count, cache: 'miss' });

test('only live vendors with a schedule are refreshed, and only when due', async () => {
  const f = fixture({ results: [ok(100), ok(100)] });
  await f.m.tick();
  assert.deepEqual(f.calls, ['alpha']);          // beta has no schedule, gamma is paused
  await f.m.tick();
  assert.deepEqual(f.calls, ['alpha']);          // not due yet
  f.advance(31);
  await f.m.tick();
  assert.deepEqual(f.calls, ['alpha', 'alpha']);
});

test('three failures in a row raise one alert; recovery raises a back-online alert', async () => {
  const f = fixture({ results: [new Error('boom'), { cache: 'stale', reason: 'timeout' }, new Error('boom'), new Error('boom'), ok(120)] });
  for (let i = 0; i < 3; i++) { await f.m.tick(); f.advance(11); }
  assert.equal(f.sent.length, 1, 'one alert at the third failure');
  assert.match(f.sent[0].body.title, /keeps failing/);
  await f.m.tick(); f.advance(11);                     // fourth failure: still one alert (no spam)
  assert.equal(f.sent.length, 1);
  await f.m.tick();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1].body.title, /is back/);
  assert.equal(f.m.status().vendors.alpha.down, false);
});

test('a sudden drop in stock count raises an alert; small changes do not', async () => {
  const f = fixture({ results: [ok(1000), ok(900), ok(500)] });
  await f.m.tick(); f.advance(31);
  await f.m.tick(); f.advance(31);
  assert.equal(f.sent.length, 0, '10% drop is normal');
  await f.m.tick();
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].body.title, /stock dropped/);
});

test('tiny stock lists never trigger the drop alert', async () => {
  const f = fixture({ results: [ok(10), ok(1)] });
  await f.m.tick(); f.advance(31); await f.m.tick();
  assert.equal(f.sent.length, 0);
});

test('alert history never contains the webhook address or bot token, even if a delivery error mentions them', async () => {
  const f = fixture({ env: { TELEGRAM_BOT_TOKEN: '123456789:abcdefghijklmnopqrstuvwxyzABCDEF012', TELEGRAM_CHAT_ID: '42' }, results: [] });
  const secretUrl = f.env.ALERT_WEBHOOK_URL, tok = f.env.TELEGRAM_BOT_TOKEN;
  const boom = async (u) => { throw new Error(`connect failed for ${typeof u === 'string' ? u : ''}`); };
  const m = createMonitor({ hub: { list: () => [], log() {} }, env: f.env, file: path.join(f.dir, 'm2.json'), webhookPost: boom, fetchImpl: async (u) => boom(u) });
  const rec = await m.notify({ title: 'x', message: `see ${secretUrl} and ${tok}` });
  const text = JSON.stringify(rec) + JSON.stringify(m.status()) + fs.readFileSync(path.join(f.dir, 'm2.json'), 'utf8');
  assert.equal(rec.sent.length, 0);
  assert.equal(rec.errors.length, 2);
  assert.ok(!text.includes('SECRET-PATH-123'), 'webhook path leaked');
  assert.ok(!text.includes('abcdefghijklmnopqrstuvwxyz'), 'bot token leaked');
});

test('webhook addresses must be public https', async () => {
  for (const bad of ['http://hooks.example.com/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://169.254.169.254/latest', 'https://10.0.0.5/x', 'https://192.168.1.2/x', 'https://[::1]/x', 'https://user:pw@hooks.example.com/x', 'https://intranet/x', 'not a url'])
    assert.throws(() => safeWebhook(bad), undefined, bad);
  assert.doesNotThrow(() => safeWebhook('https://hooks.slack.com/services/T/B/x'));
  assert.equal(isPrivateIp('169.254.169.254'), true);
  assert.equal(isPrivateIp('::ffff:10.0.0.1'), true);
  assert.equal(isPrivateIp('fd00::1'), true);
  assert.equal(isPrivateIp('93.184.216.34'), false);
  // more reserved ranges that a simple private-address list misses
  for (const bad of ['https://198.18.0.1/', 'https://192.0.0.192/', 'https://192.0.2.5/', 'https://100.64.0.1/', 'https://0.0.0.0/', 'https://224.0.0.1/', 'https://255.255.255.255/', 'https://2130706433/', 'https://0x7f.1/', 'https://127.1/'])
    assert.throws(() => safeWebhook(bad), undefined, bad);
  for (const ip of ['198.18.0.1', '192.0.0.192', '::', '::1', '::ffff:127.0.0.1', '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'fe80::1', 'fec0::1', 'fd12::1', 'ff02::1', '2001:db8::1', '2001:0:1::1', 'not-an-ip', '']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['93.184.216.34', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946', '2a00:1450:4001:81b::200e']) assert.equal(isPrivateIp(ip), false, ip);
});

test('the connection itself refuses names that resolve to private addresses (no gap for DNS rebinding)', async () => {
  const lookupTo = (...addrs) => (host, opts, cb) => cb(null, addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  const run = (lookup, opts = {}) => new Promise((resolve) => checkedLookup(lookup)('hooks.example.com', opts, (err, a, f) => resolve({ err, a, f })));
  assert.match((await run(lookupTo('169.254.169.254'))).err.message, /public website/);
  assert.match((await run(lookupTo('93.184.216.34', '10.0.0.5'))).err.message, /public website/, 'one private answer among public ones is enough to refuse');
  assert.match((await run(lookupTo('::1'))).err.message, /public website/);
  assert.deepEqual(await run(lookupTo('93.184.216.34')), { err: null, a: '93.184.216.34', f: 4 });
  const all = await run(lookupTo('93.184.216.34'), { all: true });
  assert.equal(all.a[0].address, '93.184.216.34');
  assert.equal((await run((h, o, cb) => cb(new Error('ENOTFOUND')))).err.message, 'ENOTFOUND');
});

test('settings are validated', () => {
  const f = fixture();
  assert.throws(() => f.m.setSettings({ failures: 0 }));
  assert.throws(() => f.m.setSettings({ dropPct: 99 }));
  assert.throws(() => f.m.setSettings({ failures: 1.5 }));
  assert.deepEqual(f.m.setSettings({ failures: 2, dropPct: 40 }), { failures: 2, dropPct: 40, minStones: 20 });
});

test('console: alert channels are write-only, validated, and the test button works', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-srv-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const envFile = path.join(dir, '.env');
  const env = { ADMIN_PASSWORD: 'pw-test' };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile, env });
  const monitor = createMonitor({ hub, env, envFile, file: path.join(dir, 'monitor.json'), webhookPost: async () => {}, fetchImpl: async () => ({ ok: true, status: 200 }) });
  const srv = createServer({ hub, env, keys: createKeys({ file: path.join(dir, 'keys.json') }), monitor });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc && p.endsWith('/login')) cookie = sc.split(';')[0];
    return { status: res.status, text: await res.text() };
  };
  assert.equal((await call('GET', '/admin/api/monitor')).status, 401);
  await call('POST', '/admin/api/login', { password: 'pw-test' });
  assert.equal((await call('PUT', '/admin/api/monitor/channel/ALERT_WEBHOOK_URL', { value: 'http://insecure.example.com/x' })).status, 400);
  assert.equal((await call('PUT', '/admin/api/monitor/channel/PATH', { value: 'x' })).status, 400, 'only the known alert settings can be written');
  const put = await call('PUT', '/admin/api/monitor/channel/ALERT_WEBHOOK_URL', { value: 'https://hooks.example.com/services/TOPSECRET' });
  assert.equal(put.status, 200);
  assert.ok(!put.text.includes('TOPSECRET'));
  assert.equal(JSON.parse(put.text).channels.webhook, true);
  assert.match(fs.readFileSync(envFile, 'utf8'), /ALERT_WEBHOOK_URL=\S*TOPSECRET/);
  const tested = await call('POST', '/admin/api/monitor/test');
  assert.equal(tested.status, 200);
  assert.deepEqual(JSON.parse(tested.text).sent, ['webhook']);
  assert.ok(!(await call('GET', '/admin/api/monitor')).text.includes('TOPSECRET'));
  assert.equal(JSON.parse((await call('PUT', '/admin/api/monitor/channel/ALERT_WEBHOOK_URL', { value: '' })).text).channels.webhook, false);
  srv.close();
});

test('a vendor can be given an automatic refresh interval (5-1440 minutes)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-hub-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  hub.create({ id: 'rest-one', name: 'R', protocol: 'rest', endpoint: 'https://example.com/stock' });
  assert.equal(hub.update('rest-one', { schedule: { everyMinutes: 30 } }).schedule.everyMinutes, 30);
  assert.throws(() => hub.update('rest-one', { schedule: { everyMinutes: 2 } }), /5 to 1440/);
  assert.throws(() => hub.update('rest-one', { schedule: { everyMinutes: 'abc' } }), /5 to 1440/);
  assert.equal(hub.update('rest-one', { schedule: { everyMinutes: '' } }).schedule, null);
});

test('a vendor that is rate-limited is waited for, not reported as failing (one real failure never snowballs)', async () => {
  const gate = Object.assign(new Error('allows one request every hour'), { code: 'rate_limited' });
  const f = fixture({ results: [new Error('HTTP 500'), { cache: 'stale', reasonCode: 'rate_limited', reason: 'wait' }, gate, { cache: 'stale', reasonCode: 'rate_limited' }, ok(50)] });
  for (let i = 0; i < 5; i++) { await f.m.tick(); f.advance(11); }
  const s = f.m.status().vendors.alpha;
  assert.equal(s.failures, 0, 'success resets it');
  assert.equal(f.sent.length, 0, 'no failure alert');
  const f2 = fixture({ results: [new Error('HTTP 500'), { cache: 'stale', reasonCode: 'rate_limited' }, gate, gate, gate, gate] });
  for (let i = 0; i < 6; i++) { await f2.m.tick(); f2.advance(2); }
  assert.equal(f2.m.status().vendors.alpha.failures, 1, 'only the one real failure counts');
  assert.equal(f2.sent.length, 0);
});

test('shortening a vendor schedule takes effect at once; a vendor called "constructor" cannot corrupt state', async () => {
  const f = fixture({ results: [ok(10), ok(10), ok(10)] });
  await f.m.tick();
  f.vendors[0].schedule = { everyMinutes: 1440 };
  f.advance(31); await f.m.tick();           // refreshed on the 30-min plan, next due is now a day away
  f.vendors[0].schedule = { everyMinutes: 5 };
  f.advance(6); await f.m.tick();
  assert.equal(f.calls.length, 3, 'picked up the shorter schedule instead of waiting a day');
  f.vendors.push({ id: 'constructor', name: 'C', status: 'live', schedule: { everyMinutes: 5 }, lastFetch: null });
  const before = Object.keys(Object);
  await f.m.tick().catch(() => {});
  assert.deepEqual(Object.keys(Object), before, 'the global Object was not modified');
});
