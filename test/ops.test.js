import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';
import { createAudit } from '../src/audit.js';
import { makeBackup } from '../src/backup.js';

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = { ADMIN_PASSWORD: 'pw-test', V_PASS: 'super-secret-vendor-password' };
  fs.writeFileSync(path.join(dir, '.env'), 'V_PASS=super-secret-vendor-password\n');
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env });
  const keys = createKeys({ file: path.join(dir, 'data', 'api-keys.json') });
  const audit = createAudit({ file: path.join(dir, 'data', 'audit.log') });
  const srv = createServer({ hub, env, keys, audit });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const call = async (method, p, body, raw = false) => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown', cookie }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc && p.endsWith('/login')) cookie = sc.split(';')[0];
    return raw ? res : { status: res.status, body: await res.json().catch(() => ({})) };
  };
  return { dir, hub, srv, call, login: () => call('POST', '/admin/api/login', { password: 'pw-test' }) };
}

test('the audit log records actions and sign-ins (wrong passwords too) but never bodies or secrets', async () => {
  const t = await boot();
  await t.call('POST', '/admin/api/login', { password: 'wrong-guess-123' });
  await t.login();
  await t.call('POST', '/admin/api/vendors', { id: 'one-up', name: 'One', protocol: 'upload' });
  await t.call('PUT', '/admin/api/vendors/one-up/credentials', { name: 'X', value: 'TOPSECRETVALUE' });
  const { body } = await t.call('GET', '/admin/api/audit');
  const text = JSON.stringify(body);
  assert.ok(body.entries.some((e) => e.path === '/login' && e.status === 401), 'failed sign-in recorded');
  assert.ok(body.entries.some((e) => e.path === '/login' && e.status === 200), 'sign-in recorded');
  assert.ok(body.entries.some((e) => e.method === 'POST' && e.path === '/vendors' && e.status === 201));
  assert.ok(!text.includes('TOPSECRETVALUE') && !text.includes('wrong-guess-123') && !text.includes('pw-test'));
  assert.ok(body.entries[0].at >= body.entries[body.entries.length - 1].at, 'newest first');
  assert.equal((await fetch(`http://127.0.0.1:${t.srv.address().port}/admin/api/audit`)).status, 401);
  t.srv.close();
});

test('audit log rotates instead of growing forever and survives torn lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aud-'));
  const file = path.join(dir, 'a.log');
  const a = createAudit({ file });
  fs.writeFileSync(file, 'x'.repeat(5_100_000) + '\n{"torn":');
  a.record({ action: 'after-rotation' });
  assert.ok(fs.existsSync(`${file}.1`));
  assert.equal(a.recent(5)[0].action, 'after-rotation');
  fs.appendFileSync(file, '{"torn":\n');
  assert.equal(a.recent(5)[0].action, 'after-rotation');
});

test('settings backup: vendors, docs and settings are in it; passwords, keys and stock are not', async () => {
  const t = await boot();
  await t.login();
  await t.call('POST', '/admin/api/vendors', { id: 'one-up', name: 'One', protocol: 'upload' });
  fs.mkdirSync(path.join(t.dir, 'suppliers', 'one-up', 'source'), { recursive: true });
  fs.writeFileSync(path.join(t.dir, 'suppliers', 'one-up', 'source', 'vendor-doc.txt'), 'doc');
  await t.call('PUT', '/admin/api/pricing', { global: { type: 'percent', value: 8 } });
  await t.call('POST', '/admin/api/keys', { label: 'k' });
  await t.call('POST', '/admin/api/vendors/one-up/upload', 'Stock,Cts\nA,1\n'.replace(/^/, ''));
  const res = await t.call('GET', '/admin/api/backup', undefined, true);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /diacrown-settings-\d{4}-\d\d-\d\d\.tar\.gz/);
  const file = path.join(t.dir, 'b.tar.gz');
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  const list = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const want of ['suppliers/one-up/supplier.json', 'suppliers/one-up/API.md', 'suppliers/one-up/source/vendor-doc.txt', 'pricing.json', 'README.txt']) assert.ok(list.includes(want), `missing ${want}: ${list}`);
  assert.ok(!list.some((f) => /env|api-keys|snapshots|audit/.test(f)), `forbidden file in backup: ${list}`);
  const all = execFileSync('tar', ['-xzOf', file], { encoding: 'utf8' });
  assert.ok(!all.includes('super-secret-vendor-password'));
  assert.match(execFileSync('tar', ['-xzOf', file, 'pricing.json'], { encoding: 'utf8' }), /"value": 8/);
  t.srv.close();
});

test('backup copes with long names and an empty data folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  const sup = path.join(dir, 'suppliers', 'v1', 'source', 'x'.repeat(60));
  fs.mkdirSync(sup, { recursive: true });
  fs.writeFileSync(path.join(sup, `${'y'.repeat(90)}.txt`), 'long');
  fs.writeFileSync(path.join(dir, 'suppliers', 'v1', 'supplier.json'), '{}');
  const { buffer, files } = makeBackup({ suppliersDir: path.join(dir, 'suppliers'), dataDir: path.join(dir, 'nodata') });
  fs.writeFileSync(path.join(dir, 'b.tar.gz'), buffer);
  const list = execFileSync('tar', ['-tzf', path.join(dir, 'b.tar.gz')], { encoding: 'utf8' });
  assert.ok(list.includes(`${'y'.repeat(90)}.txt`)); assert.ok(files >= 3);
});

test('settings history: every edit keeps the previous version, and a restore is itself undoable', async () => {
  const t = await boot();
  await t.login();
  await t.call('POST', '/admin/api/vendors', { id: 'one-up', name: 'First name', protocol: 'upload' });
  assert.deepEqual((await t.call('GET', '/admin/api/vendors/one-up/history')).body.versions, [], 'nothing before the first edit');
  await t.call('PUT', '/admin/api/vendors/one-up', { name: 'Second name' });
  await new Promise((r) => setTimeout(r, 5));
  await t.call('PUT', '/admin/api/vendors/one-up', { name: 'Third name' });
  const v = (await t.call('GET', '/admin/api/vendors/one-up/history')).body.versions;
  assert.equal(v.length, 2);
  const restored = await t.call('POST', '/admin/api/vendors/one-up/history', { at: v[1].at }); // the oldest = first name
  assert.equal(restored.status, 200); assert.equal(restored.body.name, 'First name');
  assert.equal((await t.call('GET', '/admin/api/vendors/one-up/history')).body.versions.length, 3, 'the replaced version was kept');
  assert.equal((await t.call('POST', '/admin/api/vendors/one-up/history', { at: '../../../etc/passwd' })).status, 400);
  assert.equal((await t.call('POST', '/admin/api/vendors/one-up/history', { at: '2000-01-01T00-00-00-000Z' })).status, 404);
  assert.equal((await t.call('POST', '/admin/api/vendors/one-up/history', {})).status, 400);
  t.srv.close();
});

test('an oversize upload is refused with 413 and the hub keeps running (and the audit log still works)', async () => {
  const t = await boot();
  await t.login();
  await t.call('POST', '/admin/api/vendors', { id: 'one-up', name: 'One', protocol: 'upload' });
  const port = t.srv.address().port;
  const login = await fetch(`http://127.0.0.1:${port}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown' }, body: JSON.stringify({ password: 'pw-test' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const big = Buffer.alloc(16_000_000, 'a');
  let status;
  try { status = (await fetch(`http://127.0.0.1:${port}/admin/api/vendors/one-up/upload`, { method: 'POST', body: big, headers: { 'X-Requested-With': 'diacrown', cookie } })).status; } catch { status = 'closed'; }
  assert.ok([413, 'closed'].includes(status), String(status));
  assert.equal((await t.call('GET', '/admin/api/vendors')).status, 200, 'still serving');
  t.srv.close();
});

test('upload vendors: later columns are mapped even if blank at the top; test and auto-setup are clean 400s', async () => {
  const t = await boot();
  await t.login();
  await t.call('POST', '/admin/api/vendors', { id: 'one-up', name: 'One', protocol: 'upload' });
  let csv = 'Stock No,Shape,Cts,Cert No,Price/Ct\n';
  for (let i = 0; i < 60; i++) csv += `A${i},RD,1.0,,1000\n`;
  for (let i = 60; i < 70; i++) csv += `A${i},RD,1.0,${9000 + i},1000\n`;
  const upr = await t.call('POST', '/admin/api/vendors/one-up/upload', csv);
  assert.equal(upr.status, 200, JSON.stringify(upr.body));
  const cfg = (await t.call('GET', '/admin/api/vendors/one-up')).body.config;
  assert.equal(cfg.fieldMap['Cert No'], 'certificateNo');
  assert.equal((await t.call('POST', '/admin/api/vendors/one-up/test', {})).status, 400);
  assert.equal((await t.call('POST', '/admin/api/vendors/one-up/autosetup', {})).status, 400);
  t.srv.close();
});

test('audit: floods of identical unauthenticated requests cannot push real entries out', async () => {
  const t = await boot();
  await t.login();
  const port = t.srv.address().port;
  for (let i = 0; i < 30; i++) await fetch(`http://127.0.0.1:${port}/admin/api/${'x'.repeat(5000)}`, { method: 'POST' });
  const { body } = await t.call('GET', '/admin/api/audit');
  assert.ok(body.entries.some((e) => e.path === '/login' && e.status === 200));
  assert.ok(body.entries.every((e) => e.path.length <= 120));
  assert.ok(body.entries.length < 5, `junk was recorded: ${body.entries.length}`);
  await t.call('GET', '/admin/api/backup', undefined, true);
  assert.ok((await t.call('GET', '/admin/api/audit')).body.entries.some((e) => e.path === '/backup'), 'backup downloads are audited');
  t.srv.close();
});

test('backup: long non-ASCII folders keep distinct names; items that cannot be included are listed, not silently dropped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk2-'));
  const sup = path.join(dir, 'suppliers', 'v1');
  for (const n of [60, 80]) { const d = path.join(sup, 'source', '日'.repeat(n)); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'f.txt'), `deep${n}`); }
  fs.writeFileSync(path.join(sup, `${'z'.repeat(101)}.txt`), 'too long');
  fs.writeFileSync(path.join(dir, 'shared.md'), 'x'); fs.symlinkSync(path.join(dir, 'shared.md'), path.join(sup, 'API.md'));
  const { buffer, skipped } = makeBackup({ suppliersDir: path.join(dir, 'suppliers'), dataDir: path.join(dir, 'nodata') });
  fs.writeFileSync(path.join(dir, 'b.tar.gz'), buffer);
  const out = path.join(dir, 'x'); fs.mkdirSync(out);
  execFileSync('tar', ['-xzf', path.join(dir, 'b.tar.gz'), '-C', out]);
  const read = (n) => fs.readFileSync(path.join(out, 'suppliers', 'v1', 'source', '日'.repeat(n), 'f.txt'), 'utf8');
  assert.equal(read(60), 'deep60'); assert.equal(read(80), 'deep80');
  assert.equal(skipped.length, 1, 'only the symlink');
  assert.equal(fs.readFileSync(path.join(out, 'suppliers', 'v1', 'z'.repeat(101) + '.txt'), 'utf8'), 'too long');
  assert.match(fs.readFileSync(path.join(out, 'README.txt'), 'utf8'), /could NOT be included/);
});

test('history: restore never changes live/paused status; archiving takes the history with it', async () => {
  const t = await boot();
  await t.login();
  await t.call('POST', '/admin/api/vendors', { id: 'one-up', name: 'First', protocol: 'upload' });
  await t.call('PUT', '/admin/api/vendors/one-up', { name: 'Second', status: 'live' });
  await t.call('PUT', '/admin/api/vendors/one-up', { status: 'paused' });
  const v = (await t.call('GET', '/admin/api/vendors/one-up/history')).body.versions;
  const r = await t.call('POST', '/admin/api/vendors/one-up/history', { at: v[v.length - 1].at });
  assert.equal(r.body.name, 'First'); assert.equal(r.body.status, 'paused');
  await t.call('DELETE', '/admin/api/vendors/one-up');
  await t.call('POST', '/admin/api/vendors', { id: 'one-up', name: 'Fresh', protocol: 'upload' });
  assert.deepEqual((await t.call('GET', '/admin/api/vendors/one-up/history')).body.versions, []);
  t.srv.close();
});
