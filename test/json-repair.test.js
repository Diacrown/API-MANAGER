import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePayload, repairJson } from '../src/parse.js';
import { createHub } from '../src/hub.js';

const row = (extra = '') => `{"Stock":291702,"Shape":"OVAL","Weight":3.04,"Color":"K","Clarity":"SI2"${extra}}`;

test('almost-valid vendor JSON is read, and every value comes out exactly as sent', () => {
  const r1 = parsePayload(`{"Result":[${row(',"Comments":"line1\nline2\tend"')}]}`).rows[0];
  assert.equal(r1.Comments, 'line1\nline2\tend'); assert.equal(r1.Stock, 291702); assert.equal(r1.Weight, 3.04);
  assert.equal(parsePayload(`{"Result":[${row(',"Price":NaN,"B":-Infinity,"C":undefined')}]}`).rows[0].Price, null);
  assert.equal(parsePayload(`{"Result":[${row()},]}`).rows.length, 1, 'trailing comma');
  assert.equal(parsePayload(`{"Result":[${row(',"N":"C:\\x it\\\'s"')}]}`).rows[0].N, "C:\\x it's", 'a lone backslash stays; \\\' becomes an apostrophe');
  assert.equal(parsePayload(`{"Result":[${row(',"U":"caf\\u00e9 \\"q\\" \\\\ \\/"')}]}`).rows[0].U, 'café "q" \\ /', 'valid escapes are untouched');
});

test('NaN or a comma inside a text value is left alone (only the structure is repaired)', () => {
  const r = parsePayload(`{"Result":[${row(',"Note":"NaN, ] and undefined are words here","Bad":NaN')}]}`).rows[0];
  assert.equal(r.Note, 'NaN, ] and undefined are words here'); assert.equal(r.Bad, null);
  const valid = `{"a":[1,2]}`; assert.equal(repairJson(valid), valid);
});

test('a reply that is cut off, or is not JSON at all, is reported plainly and is never read as CSV or as 0 stones', () => {
  assert.throws(() => parsePayload(`{"Result":[${row()},{"Stock":2,"Sha`), /cut off/);
  assert.throws(() => parsePayload(`{"Result":[${row()} garbage here\n{"x":1}]}`), /looks like JSON but could not be read \(problem at character \d+ of \d+\)/);
  assert.throws(() => parsePayload('{"a":1,\n"b":2,\n"c" 3}\n'), /could not be read/); // newlines + commas used to be mistaken for CSV
});

test('a service that answers with such JSON and no SOAP wrapper: auto-setup reads it and goes live', async () => {
  const stones = Array.from({ length: 12 }, (_, i) => row(`,"Comments":"note ${i}\nsecond line","Rate":${800 + i}`).replace('291702', String(291700 + i)));
  const body = `{"Result":[${stones.join(',')},]}`;
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(req.method === 'GET' ? '<definitions/>' : body); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jr-'));
    const cfg = JSON.parse(fs.readFileSync(new URL('../suppliers/sjw-shivam/supplier.json', import.meta.url), 'utf8'));
    cfg.endpoint = `${base}/share/sjapi.asmx`; cfg.wsdl = `${base}/share/sjapi.asmx?WSDL`;
    fs.mkdirSync(path.join(dir, 'suppliers', 'sjw-shivam'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', 'sjw-shivam', 'supplier.json'), JSON.stringify(cfg));
    const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: { SJW_USERNAME: 'demo-user', SJW_PASSWORD: 'demo-pass' } });
    const r = await hub.autoSetup('sjw-shivam');
    const login = r.steps.find((s) => /log in/i.test(s.name ?? s.label ?? ''));
    assert.ok(login?.ok, JSON.stringify(r.steps));
    assert.equal(hub.get('sjw-shivam').status, 'live', JSON.stringify(r.steps));
    assert.equal((await hub.getStock('sjw-shivam')).count, 12);
  } finally { srv.close(); }
});

test('what is not JSON still behaves as before; JSON errors quote the vendor text exactly, and name the real problem', () => {
  assert.throws(() => parsePayload('[ERROR] Invalid login'), /not JSON, XML or CSV: "\[ERROR\] Invalid login"/);
  assert.equal(parsePayload('[Stock],Carat,Price\nA1,1.0,100\nA2,2.0,200\n').rows.length, 2);
  assert.equal(parsePayload('{id};carat;price\n1;1.0;100\n').format, 'csv');
  assert.throws(() => parsePayload('{"a":1}}'), /extra text after the end/);
  assert.throws(() => parsePayload('{"a":1,"b":'), /cut off/);
  assert.throws(() => parsePayload('{"msg":"bad login for fake  pass  word77"} oops'), /fake  pass  word77/, 'spaces are kept exactly so the hub can mask a login in it');
  assert.equal(JSON.stringify(JSON.parse(repairJson('{"a":[1,2,],"b":NaN}'))), '{"a":[1,2],"b":null}');
  assert.throws(() => parsePayload('{"a":[,]}'), /could not be read/);
});
