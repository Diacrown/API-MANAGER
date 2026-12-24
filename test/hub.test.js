import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { parsePayload } from '../src/parse.js';
import { buildEnvelope } from '../src/soap.js';

const NS = 'http://tempuri.org/';
const WSDL = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:s="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" targetNamespace="${NS}">
<wsdl:types><s:schema elementFormDefault="qualified" targetNamespace="${NS}">
<s:element name="GetWebStock"><s:complexType><s:sequence><s:element minOccurs="0" maxOccurs="1" name="UserName" type="s:string"/><s:element minOccurs="0" maxOccurs="1" name="Password" type="s:string"/></s:sequence></s:complexType></s:element>
<s:element name="GetWebStockResponse"><s:complexType><s:sequence><s:element minOccurs="0" name="GetWebStockResult" type="s:string"/></s:sequence></s:complexType></s:element>
<s:element name="HelloWorld"><s:complexType/></s:element></s:schema></wsdl:types>
<wsdl:binding name="GetStockSoap" type="tns:GetStockSoap"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
<wsdl:operation name="GetWebStock"><soap:operation soapAction="${NS}GetWebStock" style="document"/></wsdl:operation></wsdl:binding></wsdl:definitions>`;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const envelope = (inner) => `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetWebStockResponse xmlns="${NS}"><GetWebStockResult>${esc(inner)}</GetWebStockResult></GetWebStockResponse></soap:Body></soap:Envelope>`;

async function setup({ rows = 3, wrongPassword = false } = {}) {
  const state = { calls: 0, last: null };
  const srv = http.createServer((req, res) => {
    if (req.method === 'GET') { res.setHeader('Content-Type', 'text/xml'); return res.end(WSDL); }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      state.calls++; state.last = { headers: req.headers, body };
      res.setHeader('Content-Type', 'text/xml');
      if (!body.includes('<UserName>me@x.com</UserName>') || !body.includes('<Password>p&amp;ss&lt;1</Password>') || wrongPassword) {
        res.statusCode = 500;
        return res.end(`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault><faultcode>soap:Server</faultcode><faultstring>Bad login</faultstring></soap:Fault></soap:Body></soap:Envelope>`);
      }
      const recs = Array.from({ length: rows }, (_, i) => `<Stock><Stock_ID>S${i}</Stock_ID><Shape>Round &amp; Brilliant</Shape><Carat>${(i + 1) / 10}</Carat></Stock>`).join('');
      res.end(envelope(`<NewDataSet>${recs}</NewDataSet>`));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/GetStock.asmx`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  fs.mkdirSync(path.join(dir, 'suppliers', 'mock'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'mock', 'supplier.json'), JSON.stringify({
    id: 'mock', name: 'Mock', status: 'test', protocol: 'soap-1.1', endpoint: base, wsdl: `${base}?WSDL`,
    soap: { namespace: NS, operation: 'GetWebStock', soapAction: `${NS}GetWebStock`, resultElement: 'GetWebStockResult' },
    params: [{ name: 'UserName', env: 'MOCK_USER' }, { name: 'Password', env: 'MOCK_PASS' }],
    fieldMap: { Stock_ID: 'stockId', Carat: 'carat' }, cache: { ttlSeconds: 60 },
  }));
  let t = 1_000_000;
  const env = { MOCK_USER: 'me@x.com', MOCK_PASS: 'p&ss<1' };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), env, now: () => t });
  hub.dir = path.join(dir, 'suppliers'); hub.snap = path.join(dir, 'snap');
  return { srv, hub, state, env, advance: (ms) => (t += ms), close: () => srv.close() };
}

test('fetches via SOAP, escapes credentials, parses DataSet XML, applies fieldMap', async () => {
  const c = await setup();
  const out = await c.hub.getStock('mock');
  assert.equal(out.cache, 'miss'); assert.equal(out.count, 3);
  assert.deepEqual(out.items[0], { stockId: 'S0', Shape: 'Round & Brilliant', carat: 0.1 }); // numeric text becomes a number
  assert.equal(c.state.last.headers.soapaction, `"${NS}GetWebStock"`);
  c.close();
});

test('cache: hit within TTL, miss after, stale served when supplier fails', async () => {
  const c = await setup();
  await c.hub.getStock('mock');
  assert.equal((await c.hub.getStock('mock')).cache, 'hit'); assert.equal(c.state.calls, 1);
  c.advance(61_000);
  assert.equal((await c.hub.getStock('mock')).cache, 'miss'); assert.equal(c.state.calls, 2);
  c.advance(61_000); c.close();
  const stale = await c.hub.getStock('mock');
  assert.equal(stale.cache, 'stale'); assert.match(stale.warning, /last good data/); assert.ok(stale.reason, 'upstream reason kept for admin');
});

test('concurrent requests share one upstream call', async () => {
  const c = await setup();
  await Promise.all([c.hub.getStock('mock'), c.hub.getStock('mock'), c.hub.getStock('mock')]);
  assert.equal(c.state.calls, 1); c.close();
});

test('SOAP fault surfaces the supplier message', async () => {
  const c = await setup({ wrongPassword: true });
  await assert.rejects(c.hub.getStock('mock'), /Bad login/);
  c.close();
});

test('missing env vars are reported by name, without calling the supplier', async () => {
  const c = await setup();
  const hub = createHub({ suppliersDir: c.hub.dir, snapshotDir: c.hub.snap, env: {} });
  await assert.rejects(hub.getStock('mock'), /MOCK_USER, MOCK_PASS/);
  assert.equal(c.state.calls, 0);
  c.close();
});

test('handles a 20,000-row payload', async () => {
  const c = await setup({ rows: 20000 });
  const out = await c.hub.getStock('mock');
  assert.equal(out.count, 20000); c.close();
});

test('inspect reads exact param names and SOAPAction from WSDL', async () => {
  const c = await setup();
  const w = await c.hub.inspect('mock');
  assert.deepEqual(w.params.map((p) => p.name), ['UserName', 'Password']);
  assert.equal(w.soapAction, `${NS}GetWebStock`); assert.equal(w.namespace, NS);
  assert.deepEqual(w.operations, ['GetWebStock', 'HelloWorld']); c.close();
});

test('gateway: api key, pagination, no secrets exposed', async () => {
  const c = await setup({ rows: 5 });
  const gw = createServer({ hub: c.hub, env: { DIACROWN_API_KEY: 'k1', ALLOWED_ORIGINS: 'https://diacrown.example' } });
  await new Promise((r) => gw.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${gw.address().port}`;
  assert.equal((await fetch(`${b}/api/stock/mock`)).status, 401);
  const h = { 'x-api-key': 'k1', Origin: 'https://diacrown.example' };
  const r = await fetch(`${b}/api/stock/mock?limit=2&offset=1`, { headers: h });
  const j = await r.json();
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://diacrown.example');
  assert.equal(j.items.length, 2); assert.equal(j.count, 5); assert.equal(j.items[0].stockId, 'S1');
  const list = JSON.stringify(await (await fetch(`${b}/api/suppliers`, { headers: h })).json());
  assert.ok(!list.includes('p&ss') && !list.includes('me@x.com'));
  assert.equal((await fetch(`${b}/api/stock/nope`, { headers: h })).status, 404);
  gw.close(); c.close();
});

test('parsePayload: JSON, CSV, single-row XML, plain-text error', () => {
  assert.equal(parsePayload('{"data":{"rows":[{"a":1},{"a":2}]}}', { recordPath: 'data.rows' }).rows.length, 2);
  assert.deepEqual(parsePayload('[{"a":1}]').rows, [{ a: 1 }]);
  assert.deepEqual(parsePayload('id,name\n1,"Smith, J"\n2,B\n').rows, [{ id: '1', name: 'Smith, J' }, { id: '2', name: 'B' }]);
  assert.deepEqual(parsePayload('<NewDataSet><Table><id>1</id></Table></NewDataSet>').rows, [{ id: '1' }]);
  assert.deepEqual(parsePayload('<r><item id="1"/><item id="2"/></r>').rows, [{ id: '1' }, { id: '2' }]);
  assert.throws(() => parsePayload('Invalid username or password'), /not JSON, XML or CSV/);
});

test('envelope rejects hostile element names', () => {
  assert.throws(() => buildEnvelope({ namespace: NS, operation: 'Get', params: [{ name: 'a><evil', value: 'x' }] }), /Invalid XML name/);
});
