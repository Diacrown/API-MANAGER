import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/hub.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(ROOT, 'suppliers', 'sjw-shivam', 'supplier.json');

test('SJW Shivam Jems: loads cleanly, is an unverified ASMX service asking for a user name and a password, holding no secret', () => {
  const raw = fs.readFileSync(file, 'utf8'); const c = JSON.parse(raw);
  assert.equal(c.id, 'sjw-shivam'); assert.equal(c.status, 'unverified'); assert.equal(c.protocol, 'soap-1.1');
  assert.equal(c.endpoint, 'https://sjworldapi.azurewebsites.net/share/sjapi.asmx'); assert.equal(c.soap.operation, 'GetData');
  assert.deepEqual(c.params, [{ name: 'UserName', env: 'SJW_USERNAME' }, { name: 'Password', env: 'SJW_PASSWORD' }]);
  assert.ok(!/password\s*[:=]\s*\S|token\s*[:=]\s*\S|[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/i.test(raw));
  const hub = createHub({ suppliersDir: path.join(ROOT, 'suppliers'), snapshotDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sjw-')), envFile: path.join(os.tmpdir(), 'sjw-none.env'), env: {} });
  assert.deepEqual(hub.problems().filter((p) => JSON.stringify(p).includes('sjw')), []);
});

test('auto-setup names the inputs the service description lists when they do not match the configured ones', async () => {
  const wsdl = '<?xml version="1.0"?><definitions targetNamespace="http://tempuri.org/"><types><schema><element name="GetData"><complexType><sequence><element name="UserID" type="s:string"/><element name="Pwd" type="s:string"/><element name="Kind" type="s:string"/></sequence></complexType></element><element name="GetDataResponse"/></schema></types></definitions>';
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/xml' }); res.end(req.method === 'GET' ? wsdl : '<x/>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjw-'));
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8')); cfg.endpoint = `${base}/share/sjapi.asmx`; cfg.wsdl = `${base}/share/sjapi.asmx?WSDL`;
    fs.mkdirSync(path.join(dir, 'suppliers', 'sjw-shivam'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', 'sjw-shivam', 'supplier.json'), JSON.stringify(cfg));
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { SJW_USERNAME: 'demo-user', SJW_PASSWORD: 'demo-pass' } });
    const r = await hub.autoSetup('sjw-shivam');
    const w = r.steps.find((s) => s.name === 'Read WSDL');
    assert.ok(w, JSON.stringify(r.steps));
    assert.match(w.detail, /WSDL lists 3 parameters: UserID, Pwd, Kind but 2 are configured - left unchanged/);
    assert.equal(r.ok, false); assert.equal(hub.get('sjw-shivam').status, 'unverified');
    assert.deepEqual(hub.get('sjw-shivam').params, [{ name: 'UserName', env: 'SJW_USERNAME' }, { name: 'Password', env: 'SJW_PASSWORD' }], 'a count mismatch must leave the configured inputs exactly as they were');
  } finally { srv.close(); }
});

const envelope = (inner) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetDataResponse xmlns="http://tempuri.org/"><GetDataResult>${inner}</GetDataResult></GetDataResponse></soap:Body></soap:Envelope>`;

test('SJW Shivam Jems: with a two-input service description, the real input names are taken over in order (user name first), the values are sent, and it goes live', async () => {
  const wsdl = '<?xml version="1.0"?><definitions targetNamespace="http://tempuri.org/"><types><schema><element name="GetData"><complexType><sequence><element name="UserID" type="s:string"/><element name="Pwd" type="s:string"/></sequence></complexType></element><element name="GetDataResponse"/></schema></types></definitions>';
  const stones = Array.from({ length: 12 }, (_, i) => ({ StockNo: `SJ${i}`, Shape: 'ROUND', Carat: 1 + i / 10, Color: 'F', Clarity: 'VS1', Rate: 800 + i }));
  const bodies = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'text/xml' }); if (req.method === 'GET') return res.end(wsdl); bodies.push(b); res.end(envelope(JSON.stringify(stones).replace(/&/g, '&amp;'))); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjw-'));
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8')); cfg.endpoint = `${base}/share/sjapi.asmx`; cfg.wsdl = `${base}/share/sjapi.asmx?WSDL`;
    fs.mkdirSync(path.join(dir, 'suppliers', 'sjw-shivam'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', 'sjw-shivam', 'supplier.json'), JSON.stringify(cfg));
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { SJW_USERNAME: 'demo-user', SJW_PASSWORD: 'demo-pass' } });
    const r = await hub.autoSetup('sjw-shivam');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.match(bodies[0], /<UserID>demo-user<\/UserID><Pwd>demo-pass<\/Pwd>/);
    assert.equal(hub.get('sjw-shivam').status, 'live'); assert.equal((await hub.getStock('sjw-shivam')).count, 12);
    const logs = JSON.stringify(hub.events()); assert.ok(!logs.includes('demo-pass') && !logs.includes('demo-user'));
    assert.deepEqual(hub.get('sjw-shivam').params.map((p) => p.env), ['SJW_USERNAME', 'SJW_PASSWORD']);
  } finally { srv.close(); }
});

async function twoInputs(wsdlInputs, wsdlNs = 'http://tempuri.org/') {
  const wsdl = `<?xml version="1.0"?><definitions targetNamespace="${wsdlNs}"><types><schema><element name="GetData"><complexType><sequence>${wsdlInputs.map((n) => `<element name="${n}" type="s:string"/>`).join('')}</sequence></complexType></element><element name="GetDataResponse"/></schema></types></definitions>`;
  const stones = Array.from({ length: 12 }, (_, i) => ({ StockNo: `SJ${i}`, Shape: 'ROUND', Carat: 1 + i / 10, Color: 'F', Clarity: 'VS1', Rate: 800 + i }));
  const bodies = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'text/xml' }); if (req.method === 'GET') return res.end(wsdl); bodies.push(b); res.end(envelope(JSON.stringify(stones))); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjw-'));
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8')); cfg.endpoint = `${base}/share/sjapi.asmx`; cfg.wsdl = `${base}/share/sjapi.asmx?WSDL`;
  fs.mkdirSync(path.join(dir, 'suppliers', 'sjw-shivam'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'sjw-shivam', 'supplier.json'), JSON.stringify(cfg));
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { SJW_USERNAME: 'demo-user', SJW_PASSWORD: 'demo-pass' } });
  return { hub, srv, bodies };
}

test('SJW Shivam Jems: a service that lists the password BEFORE the user name still gets each value in its own field, in the service\'s order', async () => {
  const { hub, srv, bodies } = await twoInputs(['Password', 'UserName']);
  try {
    const r = await hub.autoSetup('sjw-shivam');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.match(bodies[0], /<Password>demo-pass<\/Password><UserName>demo-user<\/UserName>/);
    assert.deepEqual(hub.get('sjw-shivam').params, [{ name: 'Password', env: 'SJW_PASSWORD' }, { name: 'UserName', env: 'SJW_USERNAME' }]);
  } finally { srv.close(); }
});

test('SJW Shivam Jems: different names and the password first are matched by meaning (Pwd / LoginId), never by position alone', async () => {
  const { hub, srv, bodies } = await twoInputs(['Pwd', 'LoginId']);
  try {
    const r = await hub.autoSetup('sjw-shivam');
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.match(bodies[0], /<Pwd>demo-pass<\/Pwd><LoginId>demo-user<\/LoginId>/);
  } finally { srv.close(); }
});
