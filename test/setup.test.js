import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = {}; const envFile = path.join(dir, '.env');
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: null, env });
  const gw = createServer({ hub, env, envFile, keys: createKeys({ file: path.join(dir, 'k.json') }) });
  await new Promise((r) => gw.listen(0, '127.0.0.1', r));
  const port = gw.address().port;
  const post = (p, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'diacrown', ...headers } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b || '{}'), cookie: res.headers['set-cookie'] }));
    });
    req.on('error', reject); req.end(JSON.stringify(body));
  });
  return { dir, env, envFile, port, post, close: () => gw.close() };
}

test('first-run setup: only from localhost, min length, writes .env (0600), logs you in, works once', async () => {
  const t = await boot();
  try {
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${t.port}/admin/api/status`)).json(), { setupRequired: true });
    assert.equal((await t.post('/admin/api/vendors', {})).status, 401, 'nothing is accessible before a password exists');
    assert.equal((await t.post('/admin/api/login', { password: '' })).status, 500, 'blank password can never log in');
    assert.equal((await t.post('/admin/api/setup', { password: 'long-enough-pw' }, { 'x-forwarded-for': '8.8.8.8' })).status, 403, 'proxied request refused');
    assert.equal((await t.post('/admin/api/setup', { password: 'long-enough-pw' }, { host: 'hub.example.com' })).status, 403, 'non-local Host header refused');
    assert.equal((await t.post('/admin/api/setup', { password: 'short' })).status, 400);
    assert.equal((await t.post('/admin/api/setup', { password: 'long-enough-pw' }, { 'x-requested-with': '' })).status, 403, 'CSRF header required');
    const ok = await t.post('/admin/api/setup', { password: 'long-enough-pw' });
    assert.equal(ok.status, 200); assert.match(ok.cookie[0], /dc_admin=.*HttpOnly.*SameSite=Strict/);
    assert.match(fs.readFileSync(t.envFile, 'utf8'), /^ADMIN_PASSWORD=long-enough-pw$/m);
    assert.equal(fs.statSync(t.envFile).mode & 0o777, 0o600);
    assert.equal((await t.post('/admin/api/setup', { password: 'another-password' })).status, 409, 'cannot be re-run to take over');
    assert.equal((await t.post('/admin/api/login', { password: 'long-enough-pw' })).status, 200);
    assert.equal((await t.post('/admin/api/login', { password: 'wrong-password' })).status, 401);
  } finally { t.close(); }
});

// ---- parser / correctness regressions (from the review round) ----
import { parsePayload, dig, PayloadError } from '../src/parse.js';
import { suggestMapping } from '../src/mapping.js';

test('parser: error bodies are errors, empty answers are zero rows, not fake stock records', () => {
  assert.throws(() => parsePayload('{"success":false,"message":"Invalid login"}'), (e) => e instanceof PayloadError && /Invalid login/.test(e.message));
  assert.throws(() => parsePayload('<Error><Message>Bad credentials</Message></Error>'), /Bad credentials/);
  assert.deepEqual(parsePayload('<NewDataSet/>').rows, []);
  assert.deepEqual(parsePayload('{"data":null,"total":0}').rows, []);
  assert.equal(parsePayload('{"result":[{"id":"1"},{"id":"2"}]}').rows.length, 2);
  assert.equal(parsePayload('{"stock":{"id":"1","carat":"1.0"}}', { recordPath: 'stock' }).rows.length, 1);
});

test('parser: header-only CSV is zero rows; a sentence is still an error', () => {
  assert.deepEqual(parsePayload('StockId,Shape,Carat\n').rows, []);
  assert.throws(() => parsePayload('Invalid login, try again'), PayloadError);
});

test('dig: dotted keys and array indexes', () => {
  assert.equal(dig({ '@odata.nextLink': 'x' }, '@odata.nextLink'), 'x');
  assert.equal(dig({ links: [{ next: 'n' }] }, 'links[0].next'), 'n');
  assert.equal(dig({ a: { b: 1 } }, 'a.b'), 1);
  assert.equal(dig({ a: 1 }, 'a.b'), undefined);
});

test('mapping: never suggests a rename that would overwrite an existing column', () => {
  assert.deepEqual(suggestMapping(['cts', 'carat']), {});
  assert.equal(suggestMapping(['cts', 'shape']).cts, 'carat');
});
