import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/hub.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shipped = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'suppliers', 'jodhani', 'supplier.json'), 'utf8'));
const ENV = { JODHANI_USERNAME: 'demo-user', JODHANI_PASSWORD: 'demo-pass#1$x' };

async function server(replyFor) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push({ method: req.method, url: req.url, action: req.headers.soapaction, body: b }); const r = replyFor(req, b); res.writeHead(200, { 'Content-Type': r.type ?? 'text/xml; charset=utf-8' }); res.end(r.body); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, seen, base: `http://127.0.0.1:${srv.address().port}` };
}
function hubFor(base, env, { wsdl = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jod-'));
  const cfg = shipped(); cfg.endpoint = `${base}/web_services/jodhani.asmx`; if (wsdl) cfg.wsdl = `${cfg.endpoint}?WSDL`; else delete cfg.wsdl;
  fs.mkdirSync(path.join(dir, 'suppliers', 'jodhani'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'jodhani', 'supplier.json'), JSON.stringify(cfg));
  return createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env });
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const envelope = (inner) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Stock_APIResponse xmlns="http://tempuri.org/"><Stock_APIResult>${inner}</Stock_APIResult></Stock_APIResponse></soap:Body></soap:Envelope>`;
const stones = (n) => Array.from({ length: n }, (_, i) => ({ StockNo: `JB${i}`, Shape: 'ROUND', Carat: 0.5 + i / 100, Color: 'F', Clarity: 'VS1', NetRate: 700 + i }));

test('Jodhani folder loads cleanly, asks for exactly the two logins, is https, and holds no secret', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jod-'));
  const hub = createHub({ suppliersDir: path.join(ROOT, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  assert.deepEqual(hub.problems(), []);
  const s = hub.summary(hub.get('jodhani'));
  assert.deepEqual(s.credentials.map((c) => c.env), ['JODHANI_USERNAME', 'JODHANI_PASSWORD']);
  assert.equal(s.https, true); assert.equal(hub.get('jodhani').status, 'unverified');
  const cfg = shipped();
  assert.deepEqual(cfg.params, [{ name: 'user_name', env: 'JODHANI_USERNAME' }, { name: 'password', env: 'JODHANI_PASSWORD' }]); // names of settings only
  for (const f of ['supplier.json', 'API.md']) {
    const text = fs.readFileSync(path.join(ROOT, 'suppliers', 'jodhani', f), 'utf8');
    assert.ok(!/"(token|password|secret|apikey|api_key|value)"\s*:\s*"[^"]{4,}"/i.test(text.replace(/"password": "[^"]*"\s*,?\s*(?=\})/g, '')), `${f} must not hold a literal secret value`);
    assert.ok(!/\b[0-9a-f]{32,}\b/i.test(text), `${f} must not contain a long hex string`);
  }
});

test('Jodhani: SOAP call carries user_name and password; JSON text in the result is read; secrets never reach the log', async () => {
  const { srv, seen, base } = await server(() => ({ body: envelope(esc(JSON.stringify(stones(14)))) }));
  try {
    const hub = hubFor(base, ENV);
    const r = await hub.autoSetup('jodhani');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal(seen[0].action.replace(/"/g, ''), 'http://tempuri.org/Stock_API');
    assert.match(seen[0].body, /<Stock_API xmlns="http:\/\/tempuri\.org\/"><user_name>demo-user<\/user_name><password>demo-pass#1\$x<\/password><\/Stock_API>/);
    const s = await hub.getStock('jodhani');
    assert.equal(s.count, 14); assert.equal(s.items[0].stockId, 'JB0'); assert.equal(s.items[0].pricePerCarat, 700);
    const log = JSON.stringify(hub.events());
    assert.ok(!log.includes('demo-pass') && !log.includes('demo-user'));
  } finally { srv.close(); }
});

test('Jodhani: XML text in the result (a list of <Table> rows) is read too', async () => {
  const rows = stones(13).map((x) => `<Table>${Object.entries(x).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</Table>`).join('');
  const { srv, base } = await server(() => ({ body: envelope(esc(`<NewDataSet>${rows}</NewDataSet>`)) }));
  try {
    const hub = hubFor(base, ENV);
    const r = await hub.autoSetup('jodhani');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal((await hub.getStock('jodhani')).count, 13);
  } finally { srv.close(); }
});

test('Jodhani: a rejected login shows Jodhani\'s own words, and a password echoed back is hidden', async () => {
  const { srv, base } = await server(() => ({ body: envelope(esc('Invalid user_name or password demo-pass#1$x')) }));
  try {
    const hub = hubFor(base, ENV);
    const r = await hub.autoSetup('jodhani');
    assert.equal(r.ok, false);
    const text = JSON.stringify(r);
    assert.match(text, /Invalid user_name or password/); assert.ok(!text.includes('demo-pass'));
    const t = await hub.testCall('jodhani');
    assert.ok(!JSON.stringify(t).includes('demo-pass'), 'console test call must hide the password too');
  } finally { srv.close(); }
});

test('Jodhani: if the operation name differs, auto-setup lists the real names from the WSDL', async () => {
  const wsdl = '<?xml version="1.0"?><definitions targetNamespace="http://tempuri.org/"><types><schema><element name="GetStock"/><element name="GetStockResponse"/></schema></types></definitions>';
  const { srv, base } = await server((req) => (req.method === 'GET' ? { body: wsdl } : { body: envelope(esc(JSON.stringify(stones(12)))) }));
  try {
    const hub = hubFor(base, ENV, { wsdl: true });
    const r = await hub.autoSetup('jodhani');
    const text = JSON.stringify(r.steps);
    assert.match(text, /not found/i); assert.match(text, /GetStock/);
  } finally { srv.close(); }
});

test('Jodhani: with a login missing, nothing is sent to the vendor', async () => {
  const { srv, seen, base } = await server(() => ({ body: envelope(esc(JSON.stringify(stones(12)))) }));
  try {
    const hub = hubFor(base, { JODHANI_USERNAME: 'demo-user' });
    const r = await hub.autoSetup('jodhani');
    assert.equal(r.ok, false); assert.equal(seen.length, 0);
  } finally { srv.close(); }
});

test('auto-setup does not mark a vendor live when the rows it gets back are not stones (one message row, no recognised columns)', async () => {
  const http = await import('node:http');
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify([{ Result: 'No data found for this user', Code: 7 }])); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jod-'));
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'suppliers', 'm-suresh', 'supplier.json'), 'utf8'));
    cfg.id = 'odd'; cfg.name = 'Odd'; cfg.endpoint = `http://127.0.0.1:${srv.address().port}/x`; cfg.status = 'unverified';
    fs.mkdirSync(path.join(dir, 'suppliers', 'odd'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', 'odd', 'supplier.json'), JSON.stringify(cfg));
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
    const r = await hub.autoSetup('odd');
    assert.equal(r.ok, false, JSON.stringify(r.steps));
    assert.equal(hub.get('odd').status, 'unverified', 'must stay out of the feed');
    const last = r.steps[r.steps.length - 1];
    assert.equal(last.name, 'Go live'); assert.equal(last.ok, false); assert.match(last.detail, /NOT marked live/);
    assert.deepEqual(hub.feedSources?.('*')?.map?.((s) => s.id) ?? [], [], 'nothing from this vendor may reach the feed');
  } finally { srv.close(); }
});
