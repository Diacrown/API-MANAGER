import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';
import { createAudit } from '../src/audit.js';
import { createUsers } from '../src/users.js';
import { createTwoFactorStore } from '../src/twofactor.js';
import { allowed, abilities } from '../src/roles.js';
import { code } from '../src/totp.js';
import net from 'node:net';

const PW = 'Correct-horse-battery', OWNER = 'pw-test';
async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roles-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = { ADMIN_PASSWORD: OWNER };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env });
  const twofactors = createTwoFactorStore({ dir: path.join(dir, 'data') });
  const users = createUsers({ file: path.join(dir, 'data', 'users.json') });
  const audit = createAudit({ file: path.join(dir, 'data', 'audit.log') });
  const keys = createKeys({ file: path.join(dir, 'data', 'api-keys.json') });
  const srv = createServer({ hub, env, keys, audit, twofactors, twofactor: twofactors.for('owner'), users });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body, cookie = '', type = 'application/json') => {
    const res = await fetch(`${base}/admin/api${p}`, { method, headers: { 'Content-Type': type, 'X-Requested-With': 'diacrown', cookie }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => ({})), cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const login = async (username, password, extra = {}) => call('POST', '/login', { username, password, ...extra });
  const owner = (await login('', OWNER)).cookie;
  const add = async (username, role, password = PW) => { const r = await call('POST', '/users', { username, name: username, role, password, yourPassword: OWNER }, owner); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; };
  return { dir, srv, call, login, owner, add, users, audit, twofactors, hub };
}
const as = async (t, username, role) => { await t.add(username, role); const r = await t.login(username, PW); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.cookie; };

test('the permission table: every role against the routes that matter', () => {
  const R = (role, m, p) => allowed(role, m, p);
  for (const role of ['owner', 'admin']) for (const [m, p] of [['GET', '/users'], ['POST', '/users'], ['GET', '/backup'], ['GET', '/audit'], ['PUT', '/monitor/channel/ALERT_WEBHOOK_URL'], ['POST', '/keys/abc/reveal'], ['POST', '/vendors'], ['DELETE', '/vendors/x']]) assert.equal(R(role, m, p), true, `${role} ${m} ${p}`);
  for (const [m, p] of [['GET', '/users'], ['POST', '/users'], ['DELETE', '/users/0123456789abcdef'], ['GET', '/backup'], ['GET', '/audit'], ['PUT', '/monitor/channel/TELEGRAM_BOT_TOKEN'], ['POST', '/keys/abc/reveal']]) assert.equal(R('manager', m, p), false, `manager ${m} ${p}`);
  for (const [m, p] of [['POST', '/vendors'], ['PUT', '/vendors/x'], ['DELETE', '/vendors/x'], ['PUT', '/vendors/x/credentials'], ['POST', '/vendors/x/refresh'], ['POST', '/vendors/x/test'], ['POST', '/vendors/x/upload'], ['PUT', '/pricing'], ['PUT', '/feed/settings'], ['POST', '/keys'], ['DELETE', '/keys/k'], ['GET', '/keys'], ['GET', '/vendors/x/history'], ['POST', '/vendors/x/history'], ['PUT', '/monitor/settings']]) assert.equal(R('manager', m, p), true, `manager ${m} ${p}`);
  for (const role of ['viewer', 'uploader']) {
    for (const [m, p] of [['GET', '/vendors'], ['GET', '/vendors/x'], ['GET', '/vendors/x/stock'], ['GET', '/vendors/x/export.csv'], ['GET', '/pricing'], ['GET', '/feed'], ['GET', '/feed/preview'], ['GET', '/events'], ['GET', '/monitor'], ['GET', '/me'], ['GET', '/2fa'], ['POST', '/2fa/begin'], ['POST', '/logout'], ['POST', '/account/password']]) assert.equal(R(role, m, p), true, `${role} ${m} ${p}`);
    for (const [m, p] of [['GET', '/keys'], ['GET', '/vendors/x/history'], ['GET', '/users'], ['GET', '/audit'], ['GET', '/backup'], ['POST', '/vendors'], ['PUT', '/vendors/x'], ['DELETE', '/vendors/x'], ['PUT', '/vendors/x/credentials'], ['POST', '/vendors/x/refresh'], ['POST', '/vendors/x/test'], ['POST', '/vendors/x/inspect'], ['POST', '/vendors/x/autosetup'], ['PUT', '/pricing'], ['POST', '/pricing/preview'], ['PUT', '/feed/settings'], ['POST', '/feed/media/clear'], ['POST', '/keys'], ['POST', '/keys/k/reveal'], ['DELETE', '/keys/k'], ['PUT', '/monitor/settings'], ['POST', '/monitor/test'], ['POST', '/vendors/x/history'], ['PUT', '/anything/new'], ['DELETE', '/anything/new']]) assert.equal(R(role, m, p), false, `${role} ${m} ${p}`);
  }
  assert.equal(R('uploader', 'POST', '/vendors/x/upload'), true); assert.equal(R('viewer', 'POST', '/vendors/x/upload'), false);
  assert.equal(R('uploader', 'POST', '/vendors/x/upload/y'), false); assert.equal(R('uploader', 'PUT', '/vendors/x/upload'), false);
  assert.equal(R('nonsense', 'GET', '/vendors'), false, 'an unknown role gets nothing');
  assert.equal(R(undefined, 'GET', '/vendors'), false);
  assert.deepEqual(abilities('viewer'), { write: false, upload: false, users: false, audit: false, backup: false, reveal: false, keys: false, history: false, channels: false });
  assert.equal(abilities('manager').write, true); assert.equal(abilities('manager').users, false); assert.equal(abilities('admin').users, true); assert.equal(abilities('uploader').upload, true);
});

test('every route the admin API really has is decided by the table (nothing slips through unchecked)', () => {
  const src = fs.readFileSync(new URL('../src/admin.js', import.meta.url), 'utf8');
  const paths = new Set([...src.matchAll(/p === '([^']+)'/g)].map((m) => m[1]));
  for (const p of paths) if (!['/status', '/setup', '/login'].includes(p)) { // those three are open before sign-in, by design
    const sample = p.replace(/\/$/, '');
    const viewerWrites = ['POST', 'PUT', 'DELETE'].filter((m) => allowed('viewer', m, sample) && !/^\/(logout|2fa|account)/.test(sample));
    assert.deepEqual(viewerWrites, [], `a viewer could write to ${p}`);
  }
});

test('creating people: validation, the owner password is required, hashes only on disk', async () => {
  const t = await boot();
  const body = { username: 'alice', name: 'Alice', role: 'manager', password: PW };
  assert.equal((await t.call('POST', '/users', body, t.owner)).status, 403, 'no password confirmation');
  assert.equal((await t.call('POST', '/users', { ...body, yourPassword: 'wrong' }, t.owner)).status, 403);
  assert.equal((await t.call('POST', '/users', { ...body, yourPassword: OWNER }, t.owner)).status, 201);
  assert.equal((await t.call('POST', '/users', { ...body, yourPassword: OWNER }, t.owner)).status, 409, 'duplicate');
  for (const bad of [{ username: 'Al' }, { username: 'admin' }, { username: 'owner' }, { username: 'has space' }, { username: 'ok-name', role: 'god' }, { username: 'ok-name', password: 'short' }, { username: 'ok-name', password: 'ok-name-ok-name-1' }, { username: 'ok-name', password: 'x'.repeat(201) }])
    assert.equal((await t.call('POST', '/users', { ...body, ...bad, yourPassword: OWNER }, t.owner)).status, 400, JSON.stringify(bad));
  const file = fs.readFileSync(path.join(t.dir, 'data', 'users.json'), 'utf8');
  assert.ok(!file.includes(PW), 'the password is never stored'); assert.match(file, /scrypt\$/);
  assert.equal((fs.statSync(path.join(t.dir, 'data', 'users.json')).mode & 0o777), 0o600);
  const list = await t.call('GET', '/users', undefined, t.owner);
  assert.equal(list.body.users.length, 1); assert.ok(!JSON.stringify(list.body).includes('scrypt'), 'the list never shows hashes');
  assert.deepEqual(Object.keys(list.body.roles).sort(), ['admin', 'manager', 'uploader', 'viewer']);
  t.srv.close();
});

test('signing in: team member vs owner, no hint which part was wrong, owner still works with an empty or "owner" username', async () => {
  const t = await boot(); await t.add('bob', 'viewer');
  const good = await t.login('bob', PW); assert.equal(good.status, 200);
  const me = await t.call('GET', '/me', undefined, good.cookie);
  assert.deepEqual(me.body.user, { username: 'bob', name: 'bob', role: 'viewer' }); assert.equal(me.body.can.write, false);
  assert.equal((await t.call('GET', '/me', undefined, t.owner)).body.user.role, 'owner');
  assert.equal((await t.login('owner', OWNER)).status, 200); assert.equal((await t.login('', OWNER)).status, 200);
  assert.equal((await t.login('BOB', PW)).status, 200, 'usernames are not case sensitive');
  const wrongPw = await t.login('bob', 'wrong-password-123'), noUser = await t.login('nobody', 'wrong-password-123');
  assert.equal(wrongPw.status, 401); assert.equal(noUser.status, 401); assert.equal(wrongPw.body.message, noUser.body.message);
  assert.equal((await t.login('bob', OWNER)).status, 401, 'the owner password does not open a team account');
  assert.equal((await t.login('', PW)).status, 401, 'a team password does not open the owner login');
  t.srv.close();
});

test('each role does what it may and is refused the rest, on the real routes', async () => {
  const t = await boot();
  const viewer = await as(t, 'vera', 'viewer'), upl = await as(t, 'ursula', 'uploader'), mgr = await as(t, 'mike', 'manager'), adm = await as(t, 'adam', 'admin');
  const mk = await t.call('POST', '/vendors', { id: 'csv-co', name: 'CSV Co', protocol: 'upload' }, mgr); assert.equal(mk.status, 201, JSON.stringify(mk.body));
  const csv = 'Stock No,Shape,Cts\nA1,RD,1\n';
  assert.equal((await t.call('POST', '/vendors/csv-co/upload', csv, viewer, 'text/csv')).status, 403);
  assert.equal((await t.call('POST', '/vendors/csv-co/upload', csv, upl, 'text/csv')).status, 200);
  assert.equal((await t.call('GET', '/vendors/csv-co/stock', undefined, viewer)).status, 200);
  assert.equal((await t.call('GET', '/vendors/csv-co/stock', undefined, upl)).status, 200);
  for (const c of [viewer, upl]) {
    assert.equal((await t.call('POST', '/vendors', { id: 'zz-co', name: 'ZZ', protocol: 'upload' }, c)).status, 403);
    assert.equal((await t.call('PUT', '/vendors/csv-co', { name: 'Hacked' }, c)).status, 403);
    assert.equal((await t.call('DELETE', '/vendors/csv-co', undefined, c)).status, 403);
    assert.equal((await t.call('PUT', '/vendors/csv-co/credentials', { env: 'X', value: 'y' }, c)).status, 403);
    assert.equal((await t.call('GET', '/keys', undefined, c)).status, 403);
    assert.equal((await t.call('GET', '/vendors/csv-co/history', undefined, c)).status, 403);
    assert.equal((await t.call('GET', '/users', undefined, c)).status, 403);
    assert.equal((await t.call('GET', '/backup', undefined, c)).status, 403);
    assert.equal((await t.call('GET', '/audit', undefined, c)).status, 403);
    const r = await t.call('POST', '/vendors/csv-co/refresh', undefined, c); assert.equal(r.status, 403); assert.equal(r.body.error, 'forbidden'); assert.match(r.body.message, /role/);
  }
  // a manager runs the hub but cannot manage people, see backups/audit, or show a key
  assert.equal((await t.call('PUT', '/vendors/csv-co', { name: 'CSV Company' }, mgr)).status, 200);
  assert.equal((await t.call('GET', '/keys', undefined, mgr)).status, 200);
  const k = await t.call('POST', '/keys', { label: 'site', vendors: ['*'] }, mgr); assert.equal(k.status, 201);
  assert.equal((await t.call('POST', `/keys/${k.body.id}/reveal`, { password: PW }, mgr)).status, 403);
  assert.equal((await t.call('GET', '/users', undefined, mgr)).status, 403);
  assert.equal((await t.call('POST', '/users', { username: 'evil-co', name: 'E', role: 'admin', password: PW, yourPassword: PW }, mgr)).status, 403);
  assert.equal((await t.call('GET', '/backup', undefined, mgr)).status, 403);
  assert.equal((await t.call('GET', '/audit', undefined, mgr)).status, 403);
  assert.equal((await t.call('PUT', '/monitor/channel/ALERT_WEBHOOK_URL', { value: 'https://example.com/x' }, mgr)).status, 403);
  // an admin can do all of that, with their OWN password for the key reveal
  assert.equal((await t.call('GET', '/users', undefined, adm)).status, 200);
  assert.equal((await t.call('GET', '/audit', undefined, adm)).status, 200);
  assert.equal((await t.call('POST', `/keys/${k.body.id}/reveal`, { password: OWNER }, adm)).status, 403, 'the owner password is not an admin\'s password');
  assert.equal((await t.call('POST', `/keys/${k.body.id}/reveal`, { password: PW }, adm)).status, 200);
  t.srv.close();
});

test('changing a role, resetting a password or removing someone ends their sessions at once', async () => {
  const t = await boot();
  const bob = await t.add('bob', 'manager'); const c1 = (await t.login('bob', PW)).cookie, c2 = (await t.login('bob', PW)).cookie;
  assert.equal((await t.call('GET', '/vendors', undefined, c1)).status, 200);
  assert.equal((await t.call('PUT', `/users/${bob.id}`, { role: 'viewer' }, t.owner)).status, 403, 'a role change needs the password');
  assert.equal((await t.call('PUT', `/users/${bob.id}`, { role: 'viewer', yourPassword: OWNER }, t.owner)).status, 200);
  assert.equal((await t.call('GET', '/vendors', undefined, c1)).status, 401); assert.equal((await t.call('GET', '/vendors', undefined, c2)).status, 401);
  const c3 = (await t.login('bob', PW)).cookie; assert.equal((await t.call('GET', '/me', undefined, c3)).body.user.role, 'viewer');
  assert.equal((await t.call('PUT', `/users/${bob.id}`, { name: 'Robert' }, t.owner)).status, 200); assert.equal((await t.call('GET', '/vendors', undefined, c3)).status, 200, 'a name change keeps people signed in');
  assert.equal((await t.call('POST', `/users/${bob.id}/password`, { password: 'Brand-new-passphrase-9', yourPassword: OWNER }, t.owner)).status, 200);
  assert.equal((await t.call('GET', '/vendors', undefined, c3)).status, 401); assert.equal((await t.login('bob', PW)).status, 401);
  const c4 = (await t.login('bob', 'Brand-new-passphrase-9')).cookie; assert.equal((await t.call('GET', '/vendors', undefined, c4)).status, 200);
  assert.equal((await t.call('DELETE', `/users/${bob.id}`, {}, t.owner)).status, 403);
  assert.equal((await t.call('DELETE', `/users/${bob.id}`, { yourPassword: OWNER }, t.owner)).status, 200);
  assert.equal((await t.call('GET', '/vendors', undefined, c4)).status, 401); assert.equal((await t.login('bob', 'Brand-new-passphrase-9')).status, 401);
  assert.equal((await t.call('DELETE', `/users/${bob.id}`, { yourPassword: OWNER }, t.owner)).status, 404);
  assert.equal((await t.call('DELETE', '/users/not-an-id', { yourPassword: OWNER }, t.owner)).status, 404);
  t.srv.close();
});

test('a person changes their own password: needs the current one, keeps this session, ends the others', async () => {
  const t = await boot(); await t.add('carol', 'uploader');
  const a = (await t.login('carol', PW)).cookie, b = (await t.login('carol', PW)).cookie;
  assert.equal((await t.call('POST', '/account/password', { current: 'wrong-wrong-wrong', password: 'Another-long-passphrase-3' }, a)).status, 403);
  assert.equal((await t.call('POST', '/account/password', { current: PW, password: 'short' }, a)).status, 400);
  const ok = await t.call('POST', '/account/password', { current: PW, password: 'Another-long-passphrase-3' }, a);
  assert.equal(ok.status, 200); assert.match(ok.cookie, /^dc_admin=/);
  assert.equal((await t.call('GET', '/me', undefined, ok.cookie)).status, 200, 'this browser stays signed in');
  assert.equal((await t.call('GET', '/me', undefined, a)).status, 401, 'the old session is dead'); assert.equal((await t.call('GET', '/me', undefined, b)).status, 401);
  assert.equal((await t.call('POST', '/account/password', { current: OWNER, password: 'Another-long-passphrase-3' }, t.owner)).status, 400, 'the owner changes theirs on the server');
  t.srv.close();
});

test('a team member\'s two-factor is their own: separate secret, separate recovery codes, owner unaffected', async () => {
  const t = await boot(); await t.add('dave', 'manager');
  const d = (await t.login('dave', PW)).cookie;
  const begin = await t.call('POST', '/2fa/begin', { password: PW }, d); assert.equal(begin.status, 200);
  assert.match(begin.body.uri, /dave/);
  assert.equal((await t.call('POST', '/2fa/begin', { password: OWNER }, d)).status, 403, 'it is their own password that counts');
  const on = await t.call('POST', '/2fa/enable', { code: code(begin.body.secret) }, d); assert.equal(on.status, 200); assert.equal(on.body.recoveryCodes.length, 8);
  assert.equal((await t.call('GET', '/2fa', undefined, t.owner)).body.enabled, false, 'the owner has none');
  assert.equal((await t.login('', OWNER)).status, 200, 'the owner still signs in with the password alone');
  const need = await t.login('dave', PW); assert.equal(need.status, 401); assert.equal(need.body.error, 'code_required');
  assert.equal((await t.login('dave', PW, { code: '000000' })).status, 401);
  assert.equal((await t.login('dave', PW, { code: code(begin.body.secret, Date.now() + 30_000) })).status, 200);
  assert.equal((await t.login('dave', PW, { code: on.body.recoveryCodes[0] })).status, 200); assert.equal((await t.login('dave', PW, { code: on.body.recoveryCodes[0] })).status, 401, 'a recovery code works once');
  const files = fs.readdirSync(path.join(t.dir, 'data')).filter((f) => f.startsWith('2fa')); assert.ok(files.includes('2fa.json.secret')); assert.ok(files.some((f) => /^2fa-[0-9a-f]{16}\.json$/.test(f)));
  assert.equal(files.filter((f) => f.endsWith('.secret')).length, 1, 'one shared encryption key');
  // an administrator can switch someone's two-factor off (lost phone) - with their password; removing the person deletes it
  const dave = t.users.list().find((u) => u.username === 'dave');
  assert.equal((await t.call('POST', `/users/${dave.id}/reset-2fa`, {}, t.owner)).status, 403);
  assert.equal((await t.call('POST', `/users/${dave.id}/reset-2fa`, { yourPassword: OWNER }, t.owner)).status, 200);
  assert.equal((await t.login('dave', PW)).status, 200);
  const begin2 = await t.call('POST', '/2fa/begin', { password: PW }, d); await t.call('POST', '/2fa/enable', { code: code(begin2.body.secret) }, d);
  await t.call('DELETE', `/users/${dave.id}`, { yourPassword: OWNER }, t.owner);
  assert.ok(!fs.readdirSync(path.join(t.dir, 'data')).some((f) => /^2fa-[0-9a-f]{16}\.json$/.test(f)), 'their two-factor file is gone with them');
  t.srv.close();
});

test('guessing is stopped: per address, per account, and a lockout does not reveal whether the name exists', async () => {
  const t = await boot(); await t.add('erin', 'viewer');
  for (let i = 0; i < 5; i++) assert.equal((await t.login('erin', `wrong-guess-${i}-xx`)).status, 401);
  const blocked = await t.login('erin', PW); assert.equal(blocked.status, 429, 'five misses from one address and even the right password waits');
  const t2 = await boot(); await t2.add('erin', 'viewer');
  const u = createUsers({ file: path.join(t2.dir, 'data', 'users2.json') }); u.create({ username: 'frank', name: 'f', role: 'viewer', password: PW });
  for (let i = 0; i < 20; i++) assert.equal(u.verify('frank', `wrong-guess-${i}-xx`), null);
  assert.equal(u.verify('frank', PW), null, 'after 20 misses the account itself waits, whatever the address');
  assert.equal(u.verify('nobody', PW), null);
  t.srv.close(); t2.srv.close();
});

test('the audit log says WHO: signed-in refusals are kept, anonymous noise still is not, passwords never appear', async () => {
  const t = await boot(); const v = await as(t, 'gina', 'viewer');
  await t.call('POST', '/vendors/x/refresh', undefined, v);
  await t.login('mallory', 'guess-guess-guess');
  await t.call('POST', '/vendors', { id: 'aa-co', name: 'AA', protocol: 'upload' }, t.owner);
  await new Promise((r) => setTimeout(r, 50));
  const rows = t.audit.recent(50);
  assert.ok(rows.some((r) => r.user === 'gina' && r.status === 403 && /refresh/.test(r.path)), JSON.stringify(rows));
  assert.ok(rows.some((r) => r.user === 'owner' && r.method === 'POST' && r.path === '/vendors' && r.status === 201));
  assert.ok(rows.some((r) => r.path === '/login' && r.tried === 'mallory' && r.status === 401));
  assert.ok(!fs.readFileSync(path.join(t.dir, 'data', 'audit.log'), 'utf8').includes(PW)); assert.ok(!fs.readFileSync(path.join(t.dir, 'data', 'audit.log'), 'utf8').includes('guess-guess-guess'));
  t.srv.close();
});

test('session tokens: tampering with who they are for is detected, old-format and garbage tokens are refused', async () => {
  const t = await boot(); const bob = await t.add('bob', 'viewer'); const c = (await t.login('bob', PW)).cookie;
  const tok = c.replace('dc_admin=', '').split('.');
  assert.equal(tok.length, 5);
  const forged = [...tok]; forged[2] = 'owner'; forged[3] = '0';
  assert.equal((await t.call('GET', '/me', undefined, `dc_admin=${forged.join('.')}`)).status, 401, 'cannot promote a session to the owner');
  const f2 = [...tok]; f2[3] = 'ffffffff'; assert.equal((await t.call('GET', '/me', undefined, `dc_admin=${f2.join('.')}`)).status, 401);
  for (const junk of ['dc_admin=a.b.c', 'dc_admin=a.b.c.d.e', 'dc_admin=', 'dc_admin=' + 'x.'.repeat(50)]) assert.equal((await t.call('GET', '/me', undefined, junk)).status, 401);
  assert.equal((await t.call('POST', '/logout', undefined, c)).status, 200); assert.equal((await t.call('GET', '/me', undefined, c)).status, 401, 'signing out kills it');
  t.srv.close();
});

test('the first-run setup page cannot be used to take over once team members exist, and the user store survives a restart', async () => {
  const t = await boot(); const u = await t.add('hank', 'admin');
  const again = createUsers({ file: path.join(t.dir, 'data', 'users.json') });
  assert.equal(again.list().length, 1); assert.equal(again.verify('hank', PW)?.id, u.id);
  assert.equal(createUsers({ file: path.join(t.dir, 'nothing.json') }).list().length, 0);
  fs.writeFileSync(path.join(t.dir, 'bad.json'), '{ nope'); assert.equal(createUsers({ file: path.join(t.dir, 'bad.json') }).list().length, 0, 'a damaged file is treated as empty, never crashes');
  fs.writeFileSync(path.join(t.dir, 'bad2.json'), JSON.stringify({ users: [{ id: 'x', username: 'ok-name', role: 'god', hash: 'h' }, { id: 'y', username: 'fine-one', role: 'viewer', hash: 'scrypt$a$b' }] }));
  assert.deepEqual(createUsers({ file: path.join(t.dir, 'bad2.json') }).list().map((x) => x.username), ['fine-one'], 'a record with an unknown role is dropped, not trusted');
  t.srv.close();
});

// ---- regression tests for the review findings ----
test('requests whose target starts with // are refused, so the proxy gate for /admin cannot be bypassed', async () => {
  const t = await boot();
  const raw = (target) => new Promise((resolve) => { const net = await_net(); const s = net.connect(t.srv.address().port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`)); let d = ''; s.on('data', (c) => (d += c)); s.on('end', () => resolve(d.split('\r\n')[0])); });
  const await_net = () => net;
  assert.match(await raw('//x/admin/api/status'), /400/); assert.match(await raw('//whatever/admin/'), /400/); assert.match(await raw('///admin/api/status'), /400/);
  assert.match(await raw('/admin/api/status'), /200/); assert.match(await raw('/health'), /200/);
  t.srv.close();
});

test('the audit log keeps every person\'s action, even from one address in the same minute', async () => {
  const t = await boot(); const a = await as(t, 'anna', 'manager'), b = await as(t, 'ben', 'manager');
  await t.call('POST', '/vendors', { id: 'v-one', name: 'V1', protocol: 'upload' }, a);
  await t.call('POST', '/vendors', { id: 'v-one', name: 'V1', protocol: 'upload' }, b);
  await t.login('x1x', 'guess-guess-guess'); await t.login('x2x', 'guess-guess-guess');
  await new Promise((r) => setTimeout(r, 50));
  const rows = t.audit.recent(100);
  assert.ok(rows.some((r) => r.user === 'anna' && r.path === '/vendors')); assert.ok(rows.some((r) => r.user === 'ben' && r.path === '/vendors'));
  assert.ok(rows.some((r) => r.tried === 'x1x')); assert.ok(rows.some((r) => r.tried === 'x2x'));
  t.srv.close();
});

test('only the owner manages administrators; nobody edits themselves through the Team routes', async () => {
  const t = await boot(); const adm = await t.add('adam', 'admin'); const a2 = await t.add('adele', 'admin'); const v = await t.add('vic', 'viewer');
  const ac = (await t.login('adam', PW)).cookie;
  const body = (x = {}) => ({ yourPassword: PW, ...x });
  assert.equal((await t.call('POST', '/users', body({ username: 'newadmin', name: 'n', role: 'admin', password: 'Xy-long-passphrase-77' }), ac)).status, 403, 'an admin cannot add an admin');
  assert.equal((await t.call('POST', '/users', body({ username: 'newviewer', name: 'n', role: 'viewer', password: 'Xy-long-passphrase-77' }), ac)).status, 201, 'but can add others');
  assert.equal((await t.call('PUT', `/users/${v.id}`, body({ role: 'admin' }), ac)).status, 403, 'cannot promote to admin');
  assert.equal((await t.call('PUT', `/users/${a2.id}`, body({ role: 'viewer' }), ac)).status, 403, 'cannot demote an admin');
  assert.equal((await t.call('POST', `/users/${a2.id}/password`, body({ password: 'Xy-long-passphrase-77' }), ac)).status, 403);
  assert.equal((await t.call('POST', `/users/${a2.id}/reset-2fa`, body(), ac)).status, 403);
  assert.equal((await t.call('DELETE', `/users/${a2.id}`, body(), ac)).status, 403);
  for (const [m, p, b] of [['PUT', `/users/${adm.id}`, { role: 'viewer' }], ['POST', `/users/${adm.id}/password`, { password: 'Xy-long-passphrase-77' }], ['POST', `/users/${adm.id}/reset-2fa`, {}], ['DELETE', `/users/${adm.id}`, {}]])
    assert.equal((await t.call(m, p, body(b), ac)).status, 400, `${m} ${p} on yourself`);
  assert.equal((await t.call('PUT', `/users/${a2.id}`, { role: 'manager', yourPassword: OWNER }, t.owner)).status, 200, 'the owner can');
  assert.equal((await t.call('POST', '/users', { username: 'chief', name: 'c', role: 'admin', password: 'Xy-long-passphrase-77', yourPassword: OWNER }, t.owner)).status, 201);
  t.srv.close();
});

test('an admin cannot switch their own 2FA off with only a password (the 2FA page needs a code too)', async () => {
  const t = await boot(); await t.add('adam', 'admin'); const ac = (await t.login('adam', PW)).cookie;
  const begin = await t.call('POST', '/2fa/begin', { password: PW }, ac); await t.call('POST', '/2fa/enable', { code: code(begin.body.secret) }, ac);
  const me = t.users.list().find((u) => u.username === 'adam');
  assert.equal((await t.call('POST', `/users/${me.id}/reset-2fa`, { yourPassword: PW }, ac)).status, 400);
  assert.equal((await t.call('POST', '/2fa/disable', { password: PW }, ac)).status, 403);
  assert.equal((await t.call('GET', '/2fa', undefined, ac)).body.enabled, true);
  t.srv.close();
});

test('a stranger\'s bad guesses cannot lock a person out of the address they normally sign in from', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'));
  const u = createUsers({ file: path.join(dir, 'u.json') }); u.create({ username: 'alice', name: 'a', role: 'viewer', password: PW });
  assert.ok(u.verify('alice', PW, '10.0.0.1'), 'a good sign-in from the office is remembered');
  for (let i = 0; i < 25; i++) assert.equal(u.verify('alice', `bad-guess-number-${i}`, `9.9.9.${i}`), null);
  assert.equal(u.verify('alice', PW, '9.9.9.99'), null, 'a stranger with the right password is held for now');
  assert.ok(u.verify('alice', PW, '10.0.0.1'), 'but alice from her usual address gets in');
});

test('signed-out sessions stay dead, and an address cannot start unlimited sessions', async () => {
  const t = await boot(); await t.add('vic', 'viewer');
  const old = (await t.login('', OWNER)).cookie; await t.call('POST', '/logout', undefined, old);
  let blocked = 0;
  for (let i = 0; i < 130; i++) { const r = await t.login('vic', PW); if (r.status === 429) blocked++; else if (r.cookie) await t.call('POST', '/logout', undefined, r.cookie); }
  assert.ok(blocked > 0, 'sign-in loops hit a limit instead of growing the revoked list for ever');
  assert.equal((await t.call('GET', '/me', undefined, old)).status, 401, 'the owner\'s signed-out cookie is still dead');
  t.srv.close();
});

test('password confirmations are counted per person: one person\'s typos do not block another', async () => {
  const t = await boot(); await t.add('vic', 'viewer'); const v = (await t.login('vic', PW)).cookie;
  for (let i = 0; i < 6; i++) await t.call('POST', '/account/password', { current: 'wrong-wrong-wrong', password: 'Another-long-passphrase-3' }, v);
  assert.equal((await t.call('POST', '/account/password', { current: PW, password: 'Another-long-passphrase-3' }, v)).status, 429, 'the person who mistyped is held');
  assert.equal((await t.call('POST', '/users', { username: 'zed-user', name: 'z', role: 'viewer', password: 'Xy-long-passphrase-77', yourPassword: OWNER }, t.owner)).status, 201, 'the owner is not');
  t.srv.close();
});

test('non-object JSON bodies get a clean 400, and a repetitive password is refused', async () => {
  const t = await boot(); const bob = await t.add('bob', 'viewer');
  for (const b of ['null', '5', '"x"']) assert.equal((await t.call('PUT', `/users/${bob.id}`, b, t.owner)).status, 400, b);
  assert.equal((await t.call('POST', '/users', { username: 'weak-one', name: 'w', role: 'viewer', password: 'aaaaaaaaaaaa', yourPassword: OWNER }, t.owner)).status, 400);
  t.srv.close();
});

test('the owner login is slowed for strangers after many failures from anywhere, but not for the address that signed in before', async () => {
  const { createAuth } = await import('../src/auth.js'); let now = 1_000_000; const a = createAuth({ password: 'owner-pass-xyz', now: () => now });
  assert.ok(a.login('1.1.1.1', 'owner-pass-xyz'), 'the usual address signs in');
  for (let i = 0; i < 25; i++) { a.login(`8.8.8.${i}`, 'nope'); }
  assert.equal(a.login('7.7.7.7', 'owner-pass-xyz'), null, 'a stranger is refused even with the right password while the account is under attack');
  assert.ok(a.login('1.1.1.1', 'owner-pass-xyz'), 'the usual address still works');
  now += 16 * 60_000; assert.ok(a.login('7.7.7.7', 'owner-pass-xyz'), 'it clears after the window');
});
