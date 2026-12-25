import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';
import { createFx, roundFor, FxError } from '../src/fx.js';
import { createMonitor } from '../src/monitor.js';
import { createUsers } from '../src/users.js';
import { createTwoFactorStore } from '../src/twofactor.js';
import { createAudit } from '../src/audit.js';

const DAY = 86_400_000;
const ECB = (rates, date = '2030-01-15') => ({ ok: true, status: 200, text: async () => JSON.stringify({ amount: 1, base: 'USD', date, rates }) });

async function boot({ fxFetch, now } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cur-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = { ADMIN_PASSWORD: 'pw-test' };
  const clock = { t: Date.parse('2030-01-15T10:00:00Z') };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env, now: now ?? (() => clock.t),
    fetchImpl: async () => { throw new Error('upload vendors never call out'); }, fxFetch: fxFetch ?? (async () => { throw new Error('the rate service must not be called here'); }) });
  const keys = createKeys({ file: path.join(dir, 'keys.json') });
  const key = keys.create({ label: 'k', vendors: ['*'] });
  const srv = createServer({ hub, env, keys });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const call = async (method, p, body) => {
    const res = await fetch(`${base}/admin/api${p}`, { method, headers: { 'X-Requested-With': 'diacrown', 'Content-Type': 'application/json', cookie }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc && p === '/login') cookie = sc.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  await call('POST', '/login', { password: 'pw-test' });
  const api = (p) => fetch(base + p, { headers: { 'x-api-key': key.key } }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const vendor = async (id, csv, extra = {}) => {
    assert.equal((await call('POST', '/vendors', { id, name: id.toUpperCase(), protocol: 'upload' })).status, 201);
    const up = await fetch(`${base}/admin/api/vendors/${id}/upload`, { method: 'POST', headers: { 'X-Requested-With': 'diacrown', 'Content-Type': 'text/csv', cookie }, body: csv });
    assert.equal(up.status, 200, await up.clone().text());
    assert.equal((await call('PUT', `/vendors/${id}`, { status: 'live', ...extra })).status, 200);
  };
  return { hub, srv, call, api, dir, clock, vendor, base, cookie: () => cookie, close: () => srv.close() };
}
// 83,500 INR per carat is 1,000 USD per carat at 83.5 INR to the dollar
const INR_CSV = 'Stock No,Shape,Cts,Colour,Clarity,Cert No,Lab,Price/Ct,Total\nI1,RD,1.00,E,VS1,7001,GIA,83500,83500\nI2,PS,2.00,G,SI1,7002,IGI,167000,334000\n';
const USD_CSV = 'Stock No,Shape,Cts,Colour,Clarity,Cert No,Lab,Price/Ct,Total\nD1,RD,1.00,D,VS1,8001,GIA,4000,4000\n';

test('rates: set, remove, validate; a rate that jumps is held for confirmation (typo guard)', () => {
  let t = 1_000_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-')); const file = path.join(dir, 'fx.json');
  const fx = createFx({ file, now: () => t });
  assert.deepEqual(fx.rateOf('USD'), { rate: 1, source: 'base', at: null });
  assert.equal(fx.rateOf('INR'), null);
  fx.set({ manual: { inr: 83.5, EUR: '0.92' } });
  assert.equal(fx.rateOf('INR').rate, 83.5); assert.equal(fx.rateOf('EUR').rate, 0.92); assert.equal(fx.rateOf('INR').source, 'manual');
  for (const bad of [{ USD: 1 }, { INR: 0 }, { INR: -3 }, { INR: 'abc' }, { INR: 1e9 }, { INRR: 80 }, { 'I1': 80 }, { INR: 'NaN' }]) assert.throws(() => fx.set({ manual: bad }), FxError, JSON.stringify(bad));
  assert.throws(() => fx.set({ manual: null }), FxError); assert.throws(() => fx.set(null), FxError); assert.throws(() => fx.set({ auto: { enabled: 'yes' } }), FxError);
  assert.equal(fx.rateOf('INR').rate, 83.5, 'a refused change leaves everything as it was');
  assert.throws(() => fx.set({ manual: { INR: 835 } }), (e) => e.code === 'confirm_needed' && e.status === 409, 'a ten-fold change is probably a typo');
  assert.equal(fx.rateOf('INR').rate, 83.5);
  fx.set({ manual: { INR: 835 } }, { force: true }); assert.equal(fx.rateOf('INR').rate, 835);
  assert.throws(() => fx.set({ manual: { INR: 83.6 } }), (e) => e.code === 'confirm_needed', 'and so is a big drop');
  fx.set({ manual: { INR: 83.6 } }, { force: true }); fx.set({ manual: { EUR: null } }); assert.equal(fx.rateOf('EUR'), null);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(createFx({ file, now: () => t }).rateOf('INR').rate, 83.6, 'rates survive a restart');
  fs.writeFileSync(file, '{ not json'); assert.equal(createFx({ file, now: () => t }).rateOf('INR'), null, 'a damaged file means no rates, never wrong ones');
  assert.equal(roundFor(1234.5678, 'USD'), 1234.57); assert.equal(roundFor(1234.5678, 'JPY'), 1235);
});

test('automatic rates: fetched, checked, kept when the service misbehaves, stale after 5 days; typed rates always win', async () => {
  let t = Date.parse('2030-01-15T10:00:00Z'); let reply = ECB({ INR: 83.5, EUR: 0.92, ZZZ: 'x', GBP: -1 }); let calls = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-'));
  const fx = createFx({ file: path.join(dir, 'fx.json'), now: () => t, fetchImpl: async (url, opts) => { calls++; assert.equal(url, 'https://api.frankfurter.dev/v1/latest?base=USD'); assert.equal(opts.redirect, 'manual'); return typeof reply === 'function' ? reply() : reply; } });
  const s = await fx.refresh();
  assert.equal(fx.rateOf('INR').rate, 83.5); assert.equal(fx.rateOf('INR').source, 'auto'); assert.equal(fx.rateOf('GBP'), null, 'a negative rate is not accepted'); assert.equal(fx.rateOf('ZZZ'), null);
  assert.match(s.auto.error, /2 rate/);
  assert.equal(s.auto.rateDate, '2030-01-15');
  // a provider glitch: INR suddenly 10x, EUR fine
  t += 7 * 3_600_000; reply = ECB({ INR: 835, EUR: 0.93 });
  await fx.refresh(); assert.equal(fx.rateOf('INR').rate, 83.5, 'a 10x jump is not accepted'); assert.equal(fx.rateOf('EUR').rate, 0.93); assert.match(fx.status().auto.error, /INR/);
  // errors keep the old rates and are reported
  for (const bad of [{ ok: false, status: 500, text: async () => '' }, { ok: true, status: 200, text: async () => 'not json' }, { ok: true, status: 200, text: async () => JSON.stringify({ base: 'EUR', rates: { INR: 1 } }) }, ECB({}), { ok: true, status: 200, text: async () => 'x'.repeat(300_000) }, () => { throw new Error('socket hang up'); }]) {
    reply = bad; await assert.rejects(() => fx.refresh(), (e) => e.code === 'rates_unavailable' && e.status === 502); assert.equal(fx.rateOf('INR').rate, 83.5);
  }
  fx.set({ manual: { INR: 84 } }); assert.equal(fx.rateOf('INR').rate, 84, 'a typed rate wins');
  fx.set({ manual: { INR: null } }); assert.equal(fx.rateOf('INR').source, 'auto');
  t += 5 * DAY + 1000; assert.equal(fx.rateOf('INR'), null, 'older than 5 days: not used'); assert.match(fx.why('INR'), /more than 5 days/);
  fx.set({ manual: { INR: 83 } }); assert.equal(fx.rateOf('INR').rate, 83, 'a typed rate never goes stale');
});

test('the refresh runs by itself every 6 hours when switched on, retries after a failure, and alerts when rates go stale and again when they recover', async () => {
  let t = Date.parse('2030-01-15T10:00:00Z'); let fail = false; let calls = 0; const sent = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-'));
  const fx = createFx({ file: path.join(dir, 'fx.json'), now: () => t, fetchImpl: async () => { calls++; if (fail) throw new Error('down'); return ECB({ INR: 83.5 }); } });
  const notify = async (a) => { sent.push(a.level); };
  await fx.tick(notify); assert.equal(calls, 0, 'off by default');
  fx.set({ auto: { enabled: true } });
  await fx.tick(notify); assert.equal(calls, 1); await fx.tick(notify); assert.equal(calls, 1, 'not again straight away');
  t += 5 * 3_600_000; await fx.tick(notify); assert.equal(calls, 1); t += 3_600_000; await fx.tick(notify); assert.equal(calls, 2, 'every 6 hours');
  fail = true; t += 6 * 3_600_000; await fx.tick(notify); assert.equal(calls, 3); t += 5 * 60_000; await fx.tick(notify); assert.equal(calls, 3, 'waits before retrying');
  t += 20 * 60_000; await fx.tick(notify); assert.equal(calls, 4, 'retries after 20 minutes');
  assert.deepEqual(sent, [], 'no alert while the old rates are still fresh');
  for (let i = 0; i < 6; i++) { t += DAY; await fx.tick(notify); }
  assert.deepEqual(sent, ['warn'], 'one alert when the rates go stale, not one per attempt');
  fail = false; t += 21 * 60_000; await fx.tick(notify); assert.deepEqual(sent, ['warn', 'ok']);
  // the real monitor hands its notify to the rates
  const hub = createHub({ suppliersDir: (() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fxm-')); return d; })(), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {}, now: () => t, fxFetch: async () => ECB({ EUR: 0.9 }) });
  hub.setRates({ auto: { enabled: true } });
  const mon = createMonitor({ hub, env: {}, file: path.join(dir, 'monitor.json'), now: () => t });
  await mon.tick(); assert.equal(hub.fx.rateOf('EUR').rate, 0.9, 'the monitor refreshes the rates on its tick');
});

test('a vendor quoting in INR: converted to dollars first, then the markup; nothing is published without a rate', async () => {
  const t = await boot(); await t.vendor('inrco', INR_CSV);
  assert.equal((await t.call('PUT', '/vendors/inrco', { currency: 'inr' })).status, 200);
  { const g = (await t.call('GET', '/vendors/inrco')).body; assert.equal(g.config.currency, 'INR'); assert.equal(g.summary.currency, 'INR'); }
  const blocked = await t.api('/api/stock/inrco'); assert.equal(blocked.status, 503, 'INR prices with no rate are never published as if they were dollars');
  assert.equal((await t.api('/api/stock')).body.total, 0, 'and the combined feed leaves the vendor out');
  assert.equal((await t.call('PUT', '/fx', { manual: { INR: 83.5 } })).status, 200);
  const plain = (await t.api('/api/stock/inrco')).body;
  assert.deepEqual(plain.items.map((i) => [i.pricePerCarat, i.totalPrice]), [[1000, 1000], [2000, 4000]]); assert.equal(plain.currency, 'USD');
  await t.call('PUT', '/pricing', { global: { type: 'percent', value: 10 } });
  assert.deepEqual((await t.api('/api/stock/inrco')).body.items.map((i) => [i.pricePerCarat, i.totalPrice]), [[1100, 1100], [2200, 4400]], 'dollars first, then +10%');
  await t.call('PUT', '/pricing', { global: { type: 'perCarat', value: 100 } });
  assert.deepEqual((await t.api('/api/stock/inrco')).body.items.map((i) => [i.pricePerCarat, i.totalPrice]), [[1100, 1100], [2100, 4200]], '$100 per carat is dollars, not rupees');
  // a new rate takes effect at once, with no refetch
  const again = await t.call('PUT', '/fx', { manual: { INR: 90 } }); assert.equal(again.status, 200);
  const n = (await t.api('/api/stock/inrco')).body.items[0].pricePerCarat; assert.equal(n, Math.round((83500 / 90 + 100) * 100) / 100);
  await t.call('PUT', '/vendors/inrco', { currency: 'USD' }); assert.equal((await t.api('/api/stock/inrco')).body.items[0].pricePerCarat, 83600, 'back to dollars: no conversion');
  t.close();
});

test('vendor prices that cannot be converted are removed, never published in the wrong currency; unmapped price columns pause the feed', async () => {
  const t = await boot(); await t.call('PUT', '/fx', { manual: { INR: 80 } });
  await t.vendor('odd', 'Stock No,Cts,Price/Ct,Total,Rap\nX1,1.00,"8,000",8000,16000\nX2,1.00,call us,—,0\nX3,1.00,n/a,xyz 9,0\n', { currency: 'INR' });
  const items = (await t.api('/api/stock/odd')).body.items;
  assert.equal(items[0].pricePerCarat, 100); assert.equal(items[0].rapPrice, 200);
  assert.equal(items[1].pricePerCarat, 'call us', 'plain words are the vendor\'s own "no price" and stay as they are'); assert.equal(items[2].totalPrice, undefined, 'a price that holds digits but cannot be read is dropped');
  t.close();
  const u = await boot(); await u.call('PUT', '/fx', { manual: { EUR: 0.9 } });
  await u.vendor('nomap', 'Stock,Cts,Figure\nZ1,1.0,900\n', { currency: 'EUR' });
  const r = await u.api('/api/stock/nomap'); assert.equal(r.status, 503, 'EUR figures in an unmapped column would go out as they are');
  u.close();
});

test('the public feed can answer in another currency: prices, filters, sort, and the answer says what it used', async () => {
  const t = await boot(); await t.vendor('usd1', USD_CSV); await t.vendor('inrco', INR_CSV, { currency: 'INR' });
  await t.call('PUT', '/fx', { manual: { INR: 83.5, EUR: 0.92, JPY: 150 } });
  const usd = (await t.api('/api/stock')).body; assert.equal(usd.currency, 'USD'); assert.equal(usd.rate, undefined);
  assert.deepEqual(usd.items.map((i) => i.totalPrice), [1000, 4000, 4000]);
  const inr = (await t.api('/api/stock?currency=inr')).body;
  assert.equal(inr.currency, 'INR'); assert.equal(inr.rate, 83.5); assert.ok(inr.ratesUpdatedAt);
  assert.deepEqual(inr.items.map((i) => i.totalPrice), [83500, 334000, 334000]); assert.deepEqual(inr.items.map((i) => i.pricePerCarat).sort((a, b) => a - b), [83500, 167000, 334000]);
  assert.equal(inr.items[0].carat, 1, 'only prices change');
  const eur = (await t.api('/api/stock?currency=EUR&price_min=1000&sort=-price')).body;
  assert.equal(eur.matches, 2, 'the filter is in euros: 4000 USD = 3680 EUR passes, 1000 USD = 920 EUR does not'); assert.deepEqual(eur.items.map((i) => i.totalPrice), [3680, 3680]);
  assert.equal((await t.api('/api/stock?currency=EUR&price_max=920')).body.matches, 1, 'exactly 920.00 EUR is included');
  assert.equal((await t.api('/api/stock?currency=JPY&limit=1')).body.items[0].totalPrice, 150000, 'yen have no decimals');
  const bad = await t.api('/api/stock?currency=XYZ'); assert.equal(bad.status, 400); assert.match(bad.body.message, /USD, EUR, INR, JPY/);
  assert.equal((await t.api('/api/stock?currency=')).body.currency, 'USD'); assert.equal((await t.api('/api/stock?currency=US')).status, 400);
  assert.equal((await t.api('/api/stock/usd1?currency=INR')).body.items[0].totalPrice, 334000);
  t.close();
});

test('a rate that goes stale pauses what needs it, and returns the moment it is fixed', async () => {
  let reply = ECB({ INR: 83.5 }); const t = await boot({ fxFetch: async () => reply });
  await t.vendor('inrco', INR_CSV, { currency: 'INR' });
  await t.call('PUT', '/fx', { auto: { enabled: true } }); assert.equal((await t.call('POST', '/fx/refresh')).status, 200);
  assert.equal((await t.api('/api/stock/inrco')).status, 200);
  assert.equal((await t.api('/api/stock?currency=INR')).body.currency, 'INR');
  t.clock.t += 6 * DAY;
  assert.equal((await t.api('/api/stock/inrco')).status, 503, 'old automatic rate: paused, not guessed');
  assert.equal((await t.api('/api/stock?currency=INR')).status, 400, 'and not offered to the website either');
  assert.equal((await t.api('/api/stock')).body.total, 0);
  assert.equal((await t.call('GET', '/pricing')).body.vendors[0].currencyProblem.includes('more than 5 days'), true);
  reply = { ok: false, status: 503, text: async () => '' }; const f = await t.call('POST', '/fx/refresh'); assert.equal(f.status, 502); assert.match(f.body.message, /Could not update the rates/);
  await t.call('PUT', '/fx', { manual: { INR: 83.5 } }); assert.equal((await t.api('/api/stock/inrco')).status, 200, 'typing a rate fixes it at once');
  t.close();
});

test('the changes feed converts both the new and the previous price', async () => {
  const t = await boot(); await t.call('PUT', '/fx', { manual: { INR: 80, EUR: 0.5 } });
  await t.vendor('inrco', 'Stock No,Cts,Cert No,Price/Ct,Total\nC1,1.00,5001,80000,80000\nC2,1.00,5002,40000,40000\n', { currency: 'INR' });
  const up = (csv) => fetch(`${t.base}/admin/api/vendors/inrco/upload`, { method: 'POST', headers: { 'X-Requested-With': 'diacrown', 'Content-Type': 'text/csv', cookie: t.cookie() }, body: csv });
  assert.equal((await up('Stock No,Cts,Cert No,Price/Ct,Total\nC1,1.00,5001,80000,80000\nC2,1.00,5002,40000,40000\n')).status, 200); // the first list quoted in INR is the new baseline
  assert.equal((await up('Stock No,Cts,Cert No,Price/Ct,Total\nC1,1.00,5001,88000,88000\nC2,1.00,5002,40000,40000\n')).status, 200);
  const usd = (await t.api('/api/changes?type=repriced')).body; assert.equal(usd.currency, 'USD');
  assert.equal(usd.events.length, 1); assert.equal(usd.events[0].item.totalPrice, 1100); assert.equal(usd.events[0].was.totalPrice, 1000);
  const eur = (await t.api('/api/changes?type=repriced&currency=EUR')).body;
  assert.equal(eur.currency, 'EUR'); assert.equal(eur.events[0].item.totalPrice, 550); assert.equal(eur.events[0].was.totalPrice, 500);
  assert.equal((await t.api('/api/changes?currency=nope')).status, 400);
  t.close();
});

test('only managers change rates, everyone signed in can read them, and the settings backup includes them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curr-')); fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = { ADMIN_PASSWORD: 'pw-test-owner' };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env });
  const users = createUsers({ file: path.join(dir, 'data', 'users.json') }); const twofactors = createTwoFactorStore({ dir: path.join(dir, 'data') });
  const srv = createServer({ hub, env, keys: createKeys({ file: path.join(dir, 'k.json') }), audit: createAudit({ file: path.join(dir, 'data', 'audit.log') }), users, twofactors, twofactor: twofactors.for('owner') });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  for (const [u, role] of [['vera', 'viewer'], ['mia', 'manager'], ['upa', 'uploader']]) users.create({ username: u, name: u, role, password: 'Violet-harbor-tree-82' });
  const login = async (username, password) => { const r = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown' }, body: JSON.stringify({ username, password }) }); return (r.headers.get('set-cookie') ?? '').split(';')[0]; };
  const call = (cookie, m, p, b) => fetch(`${base}/admin/api${p}`, { method: m, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown', cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
  const owner = await login('', 'pw-test-owner');
  for (const u of ['vera', 'upa']) { const c = await login(u, 'Violet-harbor-tree-82'); assert.equal((await call(c, 'GET', '/fx')).status, 200); assert.equal((await call(c, 'PUT', '/fx', { manual: { INR: 80 } })).status, 403, u); assert.equal((await call(c, 'POST', '/fx/refresh')).status, 403, u); }
  const mia = await login('mia', 'Violet-harbor-tree-82'); assert.equal((await call(mia, 'PUT', '/fx', { manual: { INR: 80 } })).status, 200);
  assert.equal((await call(owner, 'PUT', '/fx', { manual: { INR: 800 } })).status, 409, 'a typo-sized change asks for confirmation');
  assert.equal((await call(owner, 'PUT', '/fx', { manual: { INR: 800 }, force: true })).status, 200);
  assert.equal((await call(mia, 'PUT', '/fx', '[]')).status, 400); assert.equal((await call(mia, 'PUT', '/fx', { manual: { USD: 2 } })).status, 400);
  const tar = zlib.gunzipSync(Buffer.from(await (await call(owner, 'GET', '/backup')).arrayBuffer())); assert.ok(tar.includes('fx.json'), 'the backup lists fx.json');
  srv.close();
});

// ---------------- regression tests for the review findings ----------------
import { num, priceKind } from '../src/money.js';
import { convertPrices } from '../src/feed.js';

test('prices written the European way are read correctly (1.200,50 is twelve hundred and a half, not 1.2)', async () => {
  for (const [text, want] of [['1.200,50', 1200.5], ['12.000,00', 12000], ['1,200.50', 1200.5], ['1,200', 1200], ['1200,50', 1200.5], ['$1,200.00', 1200], ['EUR 1.234.567,89', 1234567.89], ['1.200.000', 1200000], ['1234.5', 1234.5], ['₹ 1,23,456.78', 123456.78], ['-5', -5]]) assert.equal(num(text), want, text);
  for (const bad of ['abc', '', '1.2.3,4,5x', '12x34']) assert.equal(num(bad), null, bad);
  assert.equal(priceKind('call us'), 'none'); assert.equal(priceKind('xyz 9'), 'bad');
  const t = await boot(); await t.call('PUT', '/fx', { manual: { EUR: 0.92 } });
  await t.vendor('euro', 'Stock No,Cts,Price/Ct,Total\nE1,1.00,"1.200,50","1.200,50"\nE2,1.00,"12.000,00","12.000,00"\n', { currency: 'EUR' });
  const items = (await t.api('/api/stock/euro')).body.items;
  assert.deepEqual(items.map((i) => i.totalPrice), [1304.89, 13043.48], '1,200.50 EUR at 0.92 EUR per dollar is 1,304.89 USD');
  t.close();
});

test('the per-vendor route converts prices written as text, and drops ones it cannot read instead of mislabelling them', async () => {
  const t = await boot(); await t.call('PUT', '/fx', { manual: { INR: 80 } });
  await t.vendor('usdtext', 'Stock No,Cts,Price/Ct,Total\nT1,1.00,"$1,200.00","$1,200.00"\nT2,1.00,1500,1500\nT3,1.00,ask,"9x9"\n');
  const body = (await t.api('/api/stock/usdtext?currency=INR')).body;
  assert.equal(body.currency, 'INR');
  assert.deepEqual(body.items.map((i) => i.totalPrice), [96000, 120000, undefined].map((x, k) => (k === 2 ? body.items[2].totalPrice : x)));
  assert.equal(body.items[2].totalPrice, undefined, 'an unreadable price is removed, not shown as dollars next to an INR label');
  assert.equal(convertPrices({ totalPrice: '$10', pricePerCarat: 'n/a' }, { code: 'INR', rate: 80 }).totalPrice, 800);
  t.close();
});

test('changing a vendor\'s currency does not corrupt its change history or invent price changes', async () => {
  const t = await boot();
  await t.vendor('flip', 'Stock No,Cts,Cert No,Price/Ct,Total\nA1,1.00,6001,1000,1000\nA2,1.00,6002,1500,1500\n');
  const up = (csv) => fetch(`${t.base}/admin/api/vendors/flip/upload`, { method: 'POST', headers: { 'X-Requested-With': 'diacrown', 'Content-Type': 'text/csv', cookie: t.cookie() }, body: csv });
  assert.equal((await up('Stock No,Cts,Cert No,Price/Ct,Total\nA1,1.00,6001,1100,1100\nA3,1.00,6003,900,900\n')).status, 200); // A1 up, A2 sold, A3 new (all in USD)
  const before = (await t.api('/api/changes')).body.events.map((e) => [e.type, e.item.totalPrice, e.was?.totalPrice]).sort();
  await t.call('PUT', '/fx', { manual: { INR: 80 } }); await t.call('PUT', '/vendors/flip', { currency: 'INR' });
  const after = (await t.api('/api/changes')).body.events.map((e) => [e.type, e.item.totalPrice, e.was?.totalPrice]).sort();
  assert.deepEqual(after, before, 'old events still read as dollars after the switch');
  assert.equal((await up('Stock No,Cts,Cert No,Price/Ct,Total\nA1,1.00,6001,88000,88000\nA3,1.00,6003,72000,72000\n')).status, 200); // the same stones, now quoted in INR (1100 USD, 900 USD)
  const later = (await t.api('/api/changes')).body.events;
  assert.equal(later.filter((e) => e.type === 'repriced').length, 1, 'no invented repricing from comparing rupees with dollars');
  assert.equal((await up('Stock No,Cts,Cert No,Price/Ct,Total\nA1,1.00,6001,96000,96000\nA3,1.00,6003,72000,72000\n')).status, 200);
  const last = (await t.api('/api/changes?type=repriced')).body.events;
  const rep = last.find((e) => e.item.totalPrice === 1200); assert.ok(rep, 'a real change after the switch is recorded in INR and shown in USD'); assert.equal(rep.was.totalPrice, 1100);
  t.close();
});

test('an automatic rate the service keeps disagreeing with is held, ages, goes stale and pauses - it is not made to look fresh', async () => {
  let t = Date.parse('2030-01-15T10:00:00Z'); let reply = ECB({ INR: 83.5, EUR: 0.92 }); const sent = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-'));
  const fx = createFx({ file: path.join(dir, 'fx.json'), now: () => t, fetchImpl: async () => reply });
  fx.set({ auto: { enabled: true } }); await fx.tick(async (a) => sent.push(a.level));
  reply = ECB({ INR: 125, EUR: 0.93 }); // INR "moves" 50% at once, EUR is normal
  for (let i = 0; i < 6; i++) { t += 1 * DAY; await fx.refresh(); }
  assert.equal(fx.rateOf('EUR').source, 'auto', 'EUR keeps refreshing normally');
  assert.equal(fx.rateOf('INR'), null, 'INR was never accepted again, so after 5 days it is out of date, not "fresh"');
  assert.equal(fx.status().auto.anyStale, true);
  await fx.tick(async (a) => sent.push(a.level)); assert.deepEqual(sent, ['warn'], 'and an alert goes out');
  fx.set({ manual: { INR: 125 } }, { force: true }); assert.equal(fx.rateOf('INR').rate, 125, 'the owner can accept the new rate by typing it');
  // switching automatic updates off does not hide the problem either
  const t2 = { v: Date.parse('2030-01-15T10:00:00Z') }; const sent2 = [];
  const fx2 = createFx({ file: path.join(dir, 'fx2.json'), now: () => t2.v, fetchImpl: async () => ECB({ INR: 83.5 }) });
  fx2.set({ auto: { enabled: true } }); await fx2.refresh(); fx2.set({ auto: { enabled: false } });
  t2.v += 6 * DAY; await fx2.tick(async (a) => sent2.push(a.level)); assert.deepEqual(sent2, ['warn'], 'old automatic rates still price stock, so their expiry is announced even with updates off');
});

test('one confirmation covers only the changes it listed: the warning names every big change', () => {
  const fx = createFx({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fx-')), 'fx.json') });
  fx.set({ manual: { INR: 83, EUR: 0.92 } });
  assert.throws(() => fx.set({ manual: { INR: 8.3, EUR: 9.2 } }), (e) => e.code === 'confirm_needed' && /INR/.test(e.message) && /EUR/.test(e.message));
  assert.equal(fx.rateOf('INR').rate, 83, 'nothing was applied');
});

test('a damaged or odd fx.json cannot produce a wrong rate or crash the console', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-')); const file = path.join(dir, 'fx.json'); let t = Date.parse('2030-01-15T10:00:00Z');
  fs.writeFileSync(file, JSON.stringify({ manual: { INR: { rate: 1e999, at: 'x' }, EUR: { rate: 1e-12, at: 'x' }, GBP: { rate: 0.79, at: 'nonsense' }, constructor: { rate: 2 }, __proto__: { rate: 2 } }, auto: { rates: { JPY: 150, CHF: 'x', ZZ: 3 }, at: 'garbage' }, autoEnabled: true, lastTry: 'garbage', failures: 'many' }));
  const fx = createFx({ file, now: () => t });
  assert.equal(fx.rateOf('INR'), null); assert.equal(fx.rateOf('EUR'), null); assert.equal(fx.rateOf('GBP').rate, 0.79); assert.equal(fx.rateOf('JPY'), null, 'an automatic rate with no readable date is never trusted');
  assert.doesNotThrow(() => fx.status()); assert.doesNotThrow(() => fx.set({ manual: { AUD: 1.5 } }));
  // a clock that jumped backwards or a file from the future cannot keep an automatic rate "fresh" for ever
  const f2 = path.join(dir, 'f2.json'); fs.writeFileSync(f2, JSON.stringify({ auto: { rates: { INR: 83 }, at: '2031-01-01T00:00:00Z' }, autoEnabled: true, lastTry: '2031-01-01T00:00:00Z' }));
  const x = createFx({ file: f2, now: () => t, fetchImpl: async () => ECB({ INR: 84 }) });
  assert.equal(x.rateOf('INR'), null, 'dated far in the future: not trusted');
  return x.tick().then(() => assert.equal(x.rateOf('INR').rate, 84, 'and the refresh is not blocked by it'));
});

test('failures are reported honestly: unwritable data folder, throwing fetch, oversized or streamed answers, console throttle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-')); fs.writeFileSync(path.join(dir, 'blocker'), 'x');
  const fx = createFx({ file: path.join(dir, 'blocker', 'fx.json') });
  assert.throws(() => fx.set({ manual: { INR: 83 } }), (e) => e.code === 'save_failed' && e.status === 500); assert.equal(fx.rateOf('INR'), null, 'a change that could not be saved is not half-applied');
  let t = 1_000_000, mode = 'throw';
  const g = createFx({ file: path.join(dir, 'g.json'), now: () => t, fetchImpl: (...a) => { if (mode === 'throw') throw new Error('boom'); if (mode === 'big') { const chunk = new Uint8Array(150_000); let n = 0; return { ok: true, status: 200, headers: new Map(), body: { getReader: () => ({ read: async () => (n++ < 5 ? { done: false, value: chunk } : { done: true }), cancel: async () => { g.cancelled = true; } }) } }; } if (mode === 'declared') return { ok: true, status: 200, headers: new Map([['content-length', '9999999']]), text: async () => '{}' }; return ECB({ INR: 83.5 }); } });
  await assert.rejects(() => g.refresh(), /boom/); await assert.rejects(() => g.refresh(), /boom/); mode = 'ok'; await g.refresh(); assert.equal(g.rateOf('INR').rate, 83.5, 'a fetch that throws at once does not wedge later refreshes');
  mode = 'big'; await assert.rejects(() => g.refresh(), /unexpectedly large/); assert.equal(g.cancelled, true, 'the download is cut off, not read to the end');
  mode = 'declared'; await assert.rejects(() => g.refresh(), /unexpectedly large/);
  mode = 'ok'; await assert.rejects(() => g.refresh({ throttle: true }), (e) => e.code === 'too_soon' && e.status === 429); t += 61_000; await g.refresh({ throttle: true });
});

test('the console button is throttled; a bad ?currency= is refused before any vendor is called; rate changes are logged with their values', async () => {
  let calls = 0; const t = await boot({ fxFetch: async () => { calls++; return ECB({ INR: 83.5 }); } });
  assert.equal((await t.call('POST', '/fx/refresh')).status, 200); assert.equal((await t.call('POST', '/fx/refresh')).status, 429); assert.equal(calls, 1, 'the second click never reached the rate service');
  await t.call('PUT', '/fx', { manual: { EUR: 0.92 } }); await t.call('PUT', '/fx', { manual: { EUR: 0.95 } });
  const log = t.hub.events().map((e) => e.detail).join('\n'); assert.match(log, /EUR 0\.92 -> 0\.95/);
  let vendorCalls = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cur-')); fs.mkdirSync(path.join(dir, 'suppliers'));
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {}, fetchImpl: async () => { vendorCalls++; throw new Error('vendor called'); } });
  hub.create({ id: 'apiv', name: 'Api Vendor', protocol: 'rest', endpoint: 'https://vendor.example/stock', rest: {} }); hub.update('apiv', { status: 'live' });
  const keys = createKeys({ file: path.join(dir, 'k.json') }); const key = keys.create({ label: 'k', vendors: ['*'] }); const srv = createServer({ hub, env: {}, keys });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/stock/apiv?refresh=1&currency=ZZZ`, { headers: { 'x-api-key': key.key } });
  assert.equal(r.status, 400); assert.equal(vendorCalls, 0, 'the vendor was not contacted for a request that was going to be refused');
  srv.close(); t.close();
});
