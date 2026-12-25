import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';
import { createTwoFactor } from '../src/twofactor.js';
import { code } from '../src/totp.js';

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfa-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = { ADMIN_PASSWORD: 'pw-test' };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env });
  const twofactor = createTwoFactor({ file: path.join(dir, 'data', '2fa.json') });
  const srv = createServer({ hub, env, keys: createKeys({ file: path.join(dir, 'data', 'api-keys.json') }), twofactor });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body, cookie = '') => {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => ({})), cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const session = async () => { const r = await call('POST', '/admin/api/login', { password: 'pw-test' }); assert.equal(r.status, 200); return r.cookie; };
  return { dir, srv, call, session, twofactor };
}
async function turnOn(t) {
  const cookie = await t.session();
  const begin = await t.call('POST', '/admin/api/2fa/begin', { password: 'pw-test' }, cookie);
  assert.equal(begin.status, 200);
  const on = await t.call('POST', '/admin/api/2fa/enable', { code: code(begin.body.secret) }, cookie);
  assert.equal(on.status, 200, JSON.stringify(on.body));
  return { cookie, secret: begin.body.secret, recovery: on.body.recoveryCodes };
}

test('setup needs the password, a correct first code, and hands out 8 recovery codes once', async () => {
  const t = await boot();
  const cookie = await t.session();
  assert.equal((await t.call('POST', '/admin/api/2fa/begin', { password: 'nope' }, cookie)).status, 403);
  const begin = await t.call('POST', '/admin/api/2fa/begin', { password: 'pw-test' }, cookie);
  assert.match(begin.body.secret, /^[A-Z2-7]{32}$/); assert.match(begin.body.uri, /^otpauth:\/\/totp\//);
  assert.equal((await t.call('POST', '/admin/api/2fa/enable', { code: '000000' }, cookie)).status, 403);
  assert.equal((await t.call('GET', '/admin/api/2fa', undefined, cookie)).body.enabled, false, 'a wrong code does not turn it on');
  const on = await t.call('POST', '/admin/api/2fa/enable', { code: code(begin.body.secret) }, cookie);
  assert.equal(on.body.recoveryCodes.length, 8);
  const st = (await t.call('GET', '/admin/api/2fa', undefined, cookie)).body;
  assert.deepEqual({ enabled: st.enabled, recoveryLeft: st.recoveryLeft }, { enabled: true, recoveryLeft: 8 });
  assert.ok(!JSON.stringify(st).includes(begin.body.secret));
  const stored = fs.readFileSync(path.join(t.dir, 'data', '2fa.json'), 'utf8');
  assert.ok(!stored.includes(begin.body.secret), 'the app secret is encrypted at rest');
  for (const c of on.body.recoveryCodes) assert.ok(!stored.includes(c), 'recovery codes are stored hashed');
  assert.equal((await t.call('POST', '/admin/api/2fa/begin', { password: 'pw-test' }, cookie)).status, 409);
  assert.equal((await t.call('GET', '/admin/api/2fa')).status, 401);
  t.srv.close();
});

test('login: the password alone no longer works; a code is required, works once, and recovery codes are single use', async () => {
  const t = await boot();
  const { secret, recovery } = await turnOn(t);
  const r1 = await t.call('POST', '/admin/api/login', { password: 'pw-test' });
  assert.equal(r1.status, 401); assert.equal(r1.body.error, 'code_required'); assert.equal(r1.cookie, '');
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'wrong', code: code(secret) })).status, 401, 'a good code does not rescue a bad password');
  const bad = await t.call('POST', '/admin/api/login', { password: 'pw-test', code: '123456' });
  assert.equal(bad.status, 401); assert.equal(bad.body.error, 'wrong_code'); assert.equal(bad.cookie, '');
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test', code: code(secret) })).status, 401, 'the code used to turn it on cannot be replayed');
  const c1 = code(secret, Date.now() + 30_000);
  const ok = await t.call('POST', '/admin/api/login', { password: 'pw-test', code: c1 });
  assert.equal(ok.status, 200); assert.match(ok.cookie, /^dc_admin=/);
  assert.equal((await t.call('GET', '/admin/api/me', undefined, ok.cookie)).status, 200);
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test', code: c1 })).status, 401, 'the same code cannot be replayed');
  const rc = await t.call('POST', '/admin/api/login', { password: 'pw-test', code: recovery[0].toUpperCase() });
  assert.equal(rc.status, 200);
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test', code: recovery[0] })).status, 401, 'a recovery code works once');
  assert.equal((await t.call('GET', '/admin/api/2fa', undefined, rc.cookie)).body.recoveryLeft, 7);
  t.srv.close();
});

test('wrong codes are throttled', async () => {
  const t = await boot();
  const { secret } = await turnOn(t);
  const statuses = [];
  for (let i = 0; i < 8; i++) statuses.push((await t.call('POST', '/admin/api/login', { password: 'pw-test', code: String(100000 + i) })).status);
  assert.deepEqual(statuses.slice(0, 5), [401, 401, 401, 401, 401]);
  assert.equal(statuses[7], 429);
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test', code: code(secret) })).status, 429, 'even the right code waits while locked');
  t.srv.close();
});

test('turning it off or making new recovery codes needs the password AND a current code', async () => {
  const t = await boot();
  const { cookie, secret, recovery } = await turnOn(t);
  assert.equal((await t.call('POST', '/admin/api/2fa/disable', { password: 'pw-test', code: '000000' }, cookie)).status, 403);
  assert.equal((await t.call('POST', '/admin/api/2fa/disable', { password: 'bad', code: code(secret, Date.now() + 30_000) }, cookie)).status, 403);
  const fresh = await t.call('POST', '/admin/api/2fa/recovery', { password: 'pw-test', code: code(secret, Date.now() + 30_000) }, cookie);
  assert.equal(fresh.status, 200); assert.equal(fresh.body.recoveryCodes.length, 8);
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test', code: recovery[1] })).status, 401, 'old recovery codes are dead');
  const off = await t.call('POST', '/admin/api/2fa/disable', { password: 'pw-test', code: fresh.body.recoveryCodes[0] }, cookie);
  assert.equal(off.status, 200);
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test' })).status, 200, 'password only again');
  t.srv.close();
});

test('state survives a restart; a MISSING file means off, a DAMAGED one fails closed (never silently password-only)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfa2-'));
  const file = path.join(dir, '2fa.json');
  const a = createTwoFactor({ file });
  const { secret } = a.begin('admin');
  a.enable('1.1.1.1', code(secret));
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'atomic write leaves no temp files');
  const b = createTwoFactor({ file });
  assert.equal(b.enabled, true);
  assert.equal(b.check('1.1.1.1', code(secret, Date.now() + 30_000)), true);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, 40)); // a torn write
  const c = createTwoFactor({ file });
  assert.equal(c.enabled, true, 'damaged = still required');
  assert.equal(c.broken, true);
  assert.equal(c.check('1.1.1.1', '123456'), 'unreadable');
  assert.equal(c.status().enabled, true);
  fs.rmSync(file);
  assert.equal(createTwoFactor({ file }).enabled, false, 'no file = not set up');
});

test('reset-2fa (deleting the file from another process) takes effect in the running hub, and /setup cannot bypass 2FA', async () => {
  const t = await boot();
  await turnOn(t);
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test' })).body.error, 'code_required');
  fs.rmSync(path.join(t.dir, 'data', '2fa.json'));
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test' })).status, 200, 'now password only');
  t.srv.close();
  const t2 = await boot();
  await turnOn(t2);
  const noPw = createServer({ hub: createHub({ suppliersDir: path.join(t2.dir, 'suppliers'), snapshotDir: path.join(t2.dir, 'data', 'snapshots'), envFile: path.join(t2.dir, '.env'), env: {} }), env: {}, keys: createKeys({ file: path.join(t2.dir, 'data', 'api-keys.json') }), twofactor: t2.twofactor });
  await new Promise((r) => noPw.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${noPw.address().port}/admin/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown' }, body: JSON.stringify({ password: 'a-new-password-1' }) });
  assert.equal(res.status, 409); assert.equal(res.headers.get('set-cookie'), null);
  noPw.close(); t2.srv.close();
});

test('a damaged 2FA file blocks sign-in with a clear message; an unusable key is not blamed on the user and does not burn the lockout', async () => {
  const t = await boot();
  const { secret, recovery } = await turnOn(t);
  fs.rmSync(path.join(t.dir, 'data', '2fa.json.secret')); // the key file is gone
  const st = await t.call('POST', '/admin/api/login', { password: 'pw-test', code: code(secret, Date.now() + 30_000) });
  assert.equal(st.status, 503); assert.equal(st.body.error, 'two_factor_unreadable'); assert.match(st.body.message, /reset-2fa/);
  for (let i = 0; i < 8; i++) await t.call('POST', '/admin/api/login', { password: 'pw-test', code: '123456' });
  assert.equal((await t.call('POST', '/admin/api/login', { password: 'pw-test', code: recovery[0] })).status, 200, 'recovery codes still work and the lockout was not burnt');
  t.srv.close();
});

test('the wrong-code counter forgets old streaks and a good code clears it', () => {
  let clock = 1_000_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfa3-'));
  const a = createTwoFactor({ file: path.join(dir, '2fa.json'), now: () => clock });
  const { secret } = a.begin('x'); a.enable('9.9.9.9', code(secret, clock));
  for (let i = 0; i < 5; i++) { assert.equal(a.check('1.1.1.1', '000000'), false); clock += 3 * 86_400_000; }
  assert.equal(a.check('1.1.1.1', '000000'), false, 'an old streak does not lock the sixth typo');
  clock += 60_000;
  assert.equal(a.check('1.1.1.1', code(secret, clock)), true);
});
