import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/hub.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shipped = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'suppliers', 'shree-ramdoot', 'supplier.json'), 'utf8'));

async function server(replyFor) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push({ method: req.method, url: req.url, body: b }); const r = replyFor(req, b); res.writeHead(200, { 'Content-Type': r.type }); res.end(r.body); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, seen, base: `http://127.0.0.1:${srv.address().port}` };
}
function hubFor(base, env, { wsdl = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srd-'));
  const cfg = shipped(); cfg.endpoint = `${base}/webservice.asmx`; if (wsdl) cfg.wsdl = `${base}/webservice.asmx?WSDL`; else delete cfg.wsdl;
  fs.mkdirSync(path.join(dir, 'suppliers', 'shree-ramdoot'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'shree-ramdoot', 'supplier.json'), JSON.stringify(cfg));
  return createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env });
}
const table = (n) => ({ MESSAGE: [{ ErrorMessage: 'Success', ErrorCode: '1', AlertTypeCode: '0' }], TABLE: Array.from({ length: n }, (_, i) => ({ STOCK_ID: `guid-${i}`, StockNo: `SRD${i}`, Shape: 'ROUND', Carat: 0.5 + i / 100, Color: 'E', Clarity: 'VS2', NetRate: 800 + i })) });
const envelope = (json) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetSearchDiamond_JSONResponse xmlns="http://www.axoneinfotech.com/"><GetSearchDiamond_JSONResult>${json.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</GetSearchDiamond_JSONResult></GetSearchDiamond_JSONResponse></soap:Body></soap:Envelope>`;

test('Shree Ramdoot folder loads cleanly, asks for exactly the token, warns about plain http, holds no secret', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srd-'));
  const hub = createHub({ suppliersDir: path.join(ROOT, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
  assert.deepEqual(hub.problems(), []);
  const s = hub.summary(hub.get('shree-ramdoot'));
  assert.deepEqual(s.credentials.map((c) => c.env), ['SHREE_RAMDOOT_TOKEN']);
  assert.equal(s.https, false);
  assert.equal(hub.get('shree-ramdoot').status, 'unverified');
  const cfg = shipped();
  assert.equal(cfg.soap.operation, 'GetSearchDiamond_JSON'); // SRD has no "WithoutPrameters" method (its WSDL lists only the filter methods)
  assert.deepEqual(cfg.params.filter((p) => p.env), [{ name: 'Token', env: 'SHREE_RAMDOOT_TOKEN' }]); // only the NAME of the setting, never a value
  assert.equal(cfg.params.length, 21);
  assert.ok(cfg.params.filter((p) => !p.env).every((p) => p.value === ''), 'every filter is sent blank');
  for (const f of ['supplier.json', 'API.md']) {
    const text = fs.readFileSync(path.join(ROOT, 'suppliers', 'shree-ramdoot', f), 'utf8');
    assert.ok(!/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(text), `${f} must not contain a token-like id`);
    assert.ok(!/\b[0-9a-f]{32,}\b/i.test(text), `${f} must not contain a long hex string`);
    assert.ok(!/"(token|password|secret|apikey|api_key)"\s*:\s*"[^"]{8,}"/i.test(text), `${f} must not hold a literal secret value`);
  }
});

test('Shree Ramdoot: plain-JSON reply is read from TABLE; the token goes out as the Token parameter and never into the log', async () => {
  const { srv, seen, base } = await server(() => ({ type: 'application/json', body: JSON.stringify(table(14)) }));
  try {
    const hub = hubFor(base, { SHREE_RAMDOOT_TOKEN: 'demo-token' });
    const r = await hub.autoSetup('shree-ramdoot');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.match(seen[0].body, /<Token>demo-token<\/Token>/);
    assert.match(seen[0].body, /<GetSearchDiamond_JSON xmlns="http:\/\/www\.axoneinfotech\.com\/">/);
    for (const f of ['Shape', 'Color', 'Clarity', 'FromSize', 'ToDepthPer']) assert.match(seen[0].body, new RegExp(`<${f}></${f}>`), `${f} is sent blank`);
    assert.ok(seen[0].body.indexOf('<Shape>') < seen[0].body.indexOf('<Token>'), 'Token last, as in the WSDL order');
    const s = await hub.getStock('shree-ramdoot');
    assert.equal(s.count, 14); assert.equal(s.items[0].stockId, 'SRD0'); assert.equal(s.items[0].pricePerCarat, 800);
    assert.ok(!s.items.some((x) => 'ErrorMessage' in x));
    assert.ok(!JSON.stringify(hub.events()).includes('demo-token'));
  } finally { srv.close(); }
});

test('Shree Ramdoot: the same data wrapped in a normal SOAP envelope also works', async () => {
  const { srv, base } = await server(() => ({ type: 'text/xml; charset=utf-8', body: envelope(JSON.stringify(table(13))) }));
  try {
    const hub = hubFor(base, { SHREE_RAMDOOT_TOKEN: 'demo-token' });
    const r = await hub.autoSetup('shree-ramdoot');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal((await hub.getStock('shree-ramdoot')).count, 13);
  } finally { srv.close(); }
});

test('Shree Ramdoot: a rejected token shows the vendor message and never the token', async () => {
  const bad = { MESSAGE: [{ ErrorMessage: 'Token expired', ErrorCode: '0', AlertTypeCode: '0' }], TABLE: [] };
  const { srv, base } = await server(() => ({ type: 'application/json', body: JSON.stringify(bad) }));
  try {
    const hub = hubFor(base, { SHREE_RAMDOOT_TOKEN: 'demo-token' });
    const r = await hub.autoSetup('shree-ramdoot');
    assert.equal(r.ok, false);
    const text = JSON.stringify(r);
    assert.match(text, /Token expired/); assert.ok(!text.includes('demo-token'));
  } finally { srv.close(); }
});

test('Shree Ramdoot: if the operation name is wrong, auto-setup lists the real operation names from the WSDL', async () => {
  const wsdl = '<?xml version="1.0"?><definitions targetNamespace="http://example.test/"><types><schema><element name="GetStockList"/><element name="GetStockListResponse"/></schema></types></definitions>';
  const { srv, base } = await server((req) => (req.method === 'GET' ? { type: 'text/xml', body: wsdl } : { type: 'application/json', body: JSON.stringify(table(12)) }));
  try {
    const hub = hubFor(base, { SHREE_RAMDOOT_TOKEN: 'demo-token' }, { wsdl: true });
    const r = await hub.autoSetup('shree-ramdoot');
    const text = JSON.stringify(r.steps);
    assert.match(text, /not found/i); assert.match(text, /GetStockList/);
  } finally { srv.close(); }
});

test('Shree Ramdoot: a missing token is reported as missing credentials, with no call to the vendor', async () => {
  const { srv, seen, base } = await server(() => ({ type: 'application/json', body: JSON.stringify(table(12)) }));
  try {
    const hub = hubFor(base, {});
    const r = await hub.autoSetup('shree-ramdoot');
    assert.equal(r.ok, false);
    assert.equal(seen.length, 0);
  } finally { srv.close(); }
});

test('Shree Ramdoot: one stone with a stray "<" in its text does not break the whole refresh', async () => {
  const t = table(12); t.TABLE[3].Comments = 'Table <5% , EX<VG';
  const { srv, base } = await server(() => ({ type: 'application/json', body: JSON.stringify(t) }));
  try {
    const hub = hubFor(base, { SHREE_RAMDOOT_TOKEN: 'demo-token' });
    const r = await hub.autoSetup('shree-ramdoot');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal((await hub.getStock('shree-ramdoot')).count, 12);
  } finally { srv.close(); }
});

test('Shree Ramdoot: a full stone list is trusted even if the status line uses other wording than "Success"', async () => {
  const t = table(12); t.MESSAGE[0].ErrorMessage = 'Record(s) found';
  const { srv, base } = await server(() => ({ type: 'application/json', body: JSON.stringify(t) }));
  try {
    const hub = hubFor(base, { SHREE_RAMDOOT_TOKEN: 'demo-token' });
    const r = await hub.autoSetup('shree-ramdoot');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.equal((await hub.getStock('shree-ramdoot')).count, 12);
  } finally { srv.close(); }
});

test('Shree Ramdoot: a vendor that echoes the token in its error never shows it (auto-setup AND the console test call)', async () => {
  const bad = { MESSAGE: [{ ErrorMessage: 'Token demo-token-12345 is not allowed from this IP', ErrorCode: '0' }], TABLE: [] };
  const { srv, base } = await server(() => ({ type: 'application/json', body: JSON.stringify(bad) }));
  try {
    const hub = hubFor(base, { SHREE_RAMDOOT_TOKEN: 'demo-token-12345' });
    const r = await hub.autoSetup('shree-ramdoot');
    assert.equal(r.ok, false);
    assert.match(JSON.stringify(r), /not allowed from this IP/); assert.ok(!JSON.stringify(r).includes('demo-token-12345'));
    const t = await hub.testCall('shree-ramdoot');
    assert.match(JSON.stringify(t), /not allowed from this IP/);
    assert.ok(!JSON.stringify(t).includes('demo-token-12345'), 'console test call must hide the token in raw and parsed.error');
    assert.ok(!JSON.stringify(hub.events()).includes('demo-token-12345'));
  } finally { srv.close(); }
});
