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

test('SJW Shivam Jems: loads cleanly, is an unverified ASMX service with no secret and no guessed login fields', () => {
  const raw = fs.readFileSync(file, 'utf8'); const c = JSON.parse(raw);
  assert.equal(c.id, 'sjw-shivam'); assert.equal(c.status, 'unverified'); assert.equal(c.protocol, 'soap-1.1');
  assert.equal(c.endpoint, 'https://sjworldapi.azurewebsites.net/share/sjapi.asmx'); assert.equal(c.soap.operation, 'GetData');
  assert.deepEqual(c.params, []);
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
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {} });
    const r = await hub.autoSetup('sjw-shivam');
    const w = r.steps.find((s) => s.name === 'Read WSDL');
    assert.ok(w, JSON.stringify(r.steps));
    assert.match(w.detail, /WSDL lists 3 parameters: UserID, Pwd, Kind but 0 are configured - left unchanged/);
    assert.equal(r.ok, false); assert.equal(hub.get('sjw-shivam').status, 'unverified');
  } finally { srv.close(); }
});
