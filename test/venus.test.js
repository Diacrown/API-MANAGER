// Venus Jewel (login -> Token_Id -> GetStock with an api_version header), run against a mock that answers like Venus's document. FAKE credentials only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/hub.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'demo-token-venus-0001';
const STONES = [
  { 'packet no.': 75120089, lab: 'GIA', shape: 'EM', carats: 1.21, 'price/cts': 3925, 'rap %': '-43.9', clarity: 'VS2', color: 'E', 'color shade': null, cut: 'VG+', pol: 'EX', sym: 'VG', fluro: null, 'fl. col': null,
    'depth %': '67.1', 'table %': '65.0', measurement: '7.67 x 5.07 x 3.40', 'l:w': '1.513', polished: 'https://img.example/a.JPG', video: 'https://img.example/a.HTML', fluorescence: null, aset: 'https://img.example/a-aset.JPG' },
  { 'packet no.': 75050094, lab: 'GIA', shape: 'CM', carats: 1.61, 'price/cts': 4690, 'rap %': '-39.1', clarity: 'VS1', color: 'H', cut: 'EX+', pol: 'EX', sym: 'EX', fluro: 'Med', 'fl. col': 'BL',
    'depth %': '65.3', 'table %': '65.0', measurement: '7.54 x 6.60 x 4.31', 'l:w': '1.142', polished: 'https://img.example/b.JPG', video: 'https://img.example/b.HTML', fluorescence: 'https://img.example/b-fl.JPG' },
];

function rig({ loginReply, stockReply } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venus-'));
  fs.cpSync(path.join(ROOT, 'suppliers', 'venus'), path.join(dir, 'suppliers', 'venus'), { recursive: true });
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ method: init.method ?? 'GET', path: u.pathname, host: u.host, headers: { ...(init.headers ?? {}) }, body: init.body });
    if (u.pathname === '/api/login') return new Response(JSON.stringify(loginReply ?? { Token_Id: TOKEN, Status: 'Success', Session_Time_out: 60, Status_Cd: 200 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.pathname === '/api/GetStock') return new Response(JSON.stringify(stockReply ?? { Status: { status_code: 200, status_message: null }, data: STONES }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('not found', { status: 404 });
  };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { VENUS_USERNAME: 'demo-user', VENUS_PASSWORD: 'demo-pass' }, fetchImpl });
  return { dir, hub, calls };
}
const header = (c, name) => Object.entries(c.headers).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

test('Venus: the shipped folder loads cleanly and asks for exactly two credentials', () => {
  const { hub } = rig();
  assert.deepEqual(hub.problems(), []);
  assert.deepEqual(hub.summary(hub.get('venus')).credentials.map((c) => c.env).sort(), ['VENUS_PASSWORD', 'VENUS_USERNAME']);
  assert.equal(hub.get('venus').status, 'unverified');
  assert.equal(hub.summary(hub.get('venus')).https, false, 'the test address is clear-text and the console says so');
  assert.ok(fs.existsSync(path.join(ROOT, 'suppliers', 'venus', 'API.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'suppliers', 'venus', 'source', 'Venus_API_v2.4.docx')));
});

test('Venus: logs in with a JSON body, sends the token and api_version, and maps the columns', async () => {
  const { hub, calls } = rig();
  const r = await hub.refresh('venus');
  assert.equal(r.count, 2);
  assert.equal(calls.filter((c) => c.path === '/api/login').length, 1, 'one login');
  const login = calls.find((c) => c.path === '/api/login');
  assert.equal(login.method, 'POST');
  assert.deepEqual(JSON.parse(login.body), { User_Name: 'demo-user', Password: 'demo-pass' });
  assert.match(String(header(login, 'content-type')), /json/);
  const get = calls.find((c) => c.path === '/api/GetStock');
  assert.equal(get.method, 'GET');
  assert.equal(header(get, 'authorization'), TOKEN, 'the token goes in Authorization with no prefix');
  assert.equal(String(header(get, 'api_version')), '1');
  const { items } = await hub.getStock('venus', { limit: 10 });
  const a = items.find((i) => i.stockId === 75120089 || i.stockId === '75120089');
  assert.ok(a, JSON.stringify(items[0]));
  assert.equal(a.carat, 1.21); assert.equal(a.pricePerCarat, 3925); assert.equal(a.discount, -43.9);
  assert.equal(a.polish, 'EX'); assert.equal(a.symmetry, 'VG');
  assert.equal(a.depthPct, 67.1); assert.equal(a.tablePct, 65); assert.equal(a.ratio, 1.513);
  assert.equal(a.measurements, '7.67 x 5.07 x 3.40');
  assert.equal(a.imageUrl, 'https://img.example/a.JPG'); assert.equal(a.videoUrl, 'https://img.example/a.HTML');
});

test('Venus: the grade "fluro" becomes fluorescence and Venus\'s picture column is moved out of its way (rename order)', async () => {
  const { hub } = rig();
  await hub.refresh('venus');
  const { items } = await hub.getStock('venus', { limit: 10 });
  const b = items.find((i) => String(i.stockId) === '75050094');
  assert.equal(b.fluorescence, 'Med', 'the grade, not the picture link');
  assert.equal(b.fluorescenceImage, 'https://img.example/b-fl.JPG');
  assert.ok(!('fluro' in b));
  const a = items.find((i) => String(i.stockId) === '75120089');
  assert.ok(a.fluorescence == null || a.fluorescence === '', 'no grade on this stone');
});

test('Venus: a rejected login or an empty reply is a clear error that never shows the password or token', async () => {
  const bad = rig({ loginReply: { Token_Id: null, Status: 'Invalid user', Status_Cd: 401 } });
  await assert.rejects(() => bad.hub.refresh('venus'), (e) => /no token was found|Login/i.test(e.message) && !e.message.includes('demo-pass'));
  const empty = rig({ stockReply: { Status: { status_code: 401, status_message: 'Unauthorized' } } });
  await assert.rejects(() => empty.hub.refresh('venus'), (e) => !e.message.includes(TOKEN) && !e.message.includes('demo-pass'));
  const all = JSON.stringify(bad.hub.events()) + JSON.stringify(empty.hub.events());
  assert.ok(!all.includes('demo-pass') && !all.includes(TOKEN));
});

test('Venus: the login fields only name environment variables; no literal value is stored in the vendor folder', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'suppliers', 'venus', 'supplier.json'), 'utf8'));
  const fields = cfg.rest.auth.fields;
  assert.deepEqual(fields.map((f) => [f.name, f.env]), [['User_Name', 'VENUS_USERNAME'], ['Password', 'VENUS_PASSWORD']]);
  assert.ok(fields.every((f) => f.value === undefined), 'credentials come from .env, never from the file');
});

test('Venus: the fluorescence mapping gives the same answer in either order (renames read the original row)', async () => {
  for (const swap of [false, true]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venus-'));
    fs.cpSync(path.join(ROOT, 'suppliers', 'venus'), path.join(dir, 'suppliers', 'venus'), { recursive: true });
    const f = path.join(dir, 'suppliers', 'venus', 'supplier.json'); const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (swap) { const { fluorescence, fluro, ...rest } = c.fieldMap; c.fieldMap = { ...rest, fluro: 'fluorescence', fluorescence: 'fluorescenceImage' }; }
    fs.writeFileSync(f, JSON.stringify(c));
    const rows = [{ 'packet no.': 1, carats: 1, 'price/cts': 100, fluro: 'Med', fluorescence: 'https://img.example/x.JPG' }];
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { VENUS_USERNAME: 'demo-user', VENUS_PASSWORD: 'demo-pass' },
      fetchImpl: async (u) => new Response(JSON.stringify(String(u).endsWith('login') ? { Token_Id: TOKEN } : { data: rows }), { status: 200, headers: { 'Content-Type': 'application/json' } }) });
    await hub.refresh('venus');
    const [it] = (await hub.getStock('venus', { limit: 5 })).items;
    assert.equal(it.fluorescence, 'Med', `swap=${swap}`); assert.equal(it.fluorescenceImage, 'https://img.example/x.JPG', `swap=${swap}`);
  }
});
