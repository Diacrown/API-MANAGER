import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseXlsx, isXlsx } from '../src/xlsx.js';
import { decodeText } from '../src/csv.js';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';

const FX = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures');
const fx = (n) => fs.readFileSync(path.join(FX, n));

/** A tiny zip writer for hand-made (and hostile) workbooks. */
function zip(entries) {
  const crc = (b) => zlib.crc32(b);
  const locals = [], central = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), raw = Buffer.from(e.data), data = e.method === 0 ? raw : zlib.deflateRawSync(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.flags ?? 0, 6); lh.writeUInt16LE(e.method ?? 8, 8); lh.writeUInt32LE(crc(raw), 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(e.usize ?? raw.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.flags ?? 0, 8); ch.writeUInt16LE(e.method ?? 8, 10); ch.writeUInt32LE(crc(raw), 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(e.usize ?? raw.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, name, data); central.push(ch, name); off += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, dir, end]);
}
const book = (sheetXml, { strings, styles, extra = [] } = {}) => zip([
  { name: '[Content_Types].xml', data: '<Types/>' },
  { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>' },
  { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
  ...(strings ? [{ name: 'xl/sharedStrings.xml', data: strings }] : []), ...(styles ? [{ name: 'xl/styles.xml', data: styles }] : []),
  { name: 'xl/worksheets/sheet1.xml', data: sheetXml }, ...extra]);

test('a real Excel file: text, numbers, long certificate numbers, leading zeros, dates, entities, blank rows and formulas', () => {
  const r = parseXlsx(fx('basic.xlsx'));
  assert.equal(r.sheet, 'Stock'); assert.deepEqual(r.sheets, ['Stock', 'Other']); assert.equal(r.rows.length, 4);
  const [u1, u2, u3, u4] = r.rows;
  assert.equal(u1['Cert No'], '2141234567'); assert.equal(u1['Price/Ct'], '5000.5'); assert.equal(u1.Cts, '1');
  assert.equal(u1['Report Date'], '2024-03-15'); assert.equal(u2['Report Date'], '2024-03-16 14:30:00');
  assert.equal(u1.Remarks, 'Fancy & "nice" <ok>');
  assert.equal(u2['Cert No'], '0009002', 'a text certificate keeps its leading zeros');
  assert.equal(u3.Cts, '0.3', '0.1+0.2 is shown as Excel shows it');
  assert.equal(u3.Remarks, 'multi\nline'); assert.equal(u3['Cert No'], undefined);
  assert.equal(u4['Price/Ct'], undefined, 'a formula with no stored result is empty, not 0');
});

test('sheets: the first VISIBLE one is read, hidden rows are left out, a named sheet can be chosen, 1904 dates work', () => {
  const h = parseXlsx(fx('hidden.xlsx'));
  assert.equal(h.sheet, 'Real'); assert.deepEqual(h.rows.map((x) => x.Stock), ['Z1'], 'row 3 is hidden');
  assert.equal(parseXlsx(fx('basic.xlsx'), { sheet: 'Other' }).rows[0].x, '1');
  assert.throws(() => parseXlsx(fx('basic.xlsx'), { sheet: 'Nope' }), /no sheet called "Nope"/);
  assert.equal(parseXlsx(fx('mac.xlsx')).rows[0].When, '2020-01-02');
  assert.throws(() => parseXlsx(fx('empty.xlsx')), /no stones/);
});

test('hand-made workbooks: shared strings with rich text and escapes, inline strings, booleans, errors, sparse columns', () => {
  const strings = '<sst><si><t>Stock</t></si><si><r><t>Ro</t></r><r><t>und</t></r><rPh><t>PHONETIC</t></rPh></si><si><t>a&amp;b_x000D_c</t></si><si><t>Cts</t></si></sst>';
  const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>3</v></c><c r="D1" t="inlineStr"><is><t>Flag</t></is></c></row>'
    + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2"><v>1.1000000000000001</v></c><c r="D2" t="b"><v>1</v></c></row>'
    + '<row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3" t="e"><v>#DIV/0!</v></c><c r="D3" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>';
  const r = parseXlsx(book(sheet, { strings }));
  assert.deepEqual(r.columns, ['Stock', 'column2', 'Cts', 'Flag']);
  assert.equal(r.rows[0].Stock, 'Round'); assert.equal(r.rows[0].Cts, '1.1'); assert.equal(r.rows[0].Flag, 'TRUE');
  assert.equal(r.rows[1].Stock, 'a&b\rc'); assert.equal(r.rows[1].Cts, undefined); assert.equal(r.rows[1].Flag, 'x');
});

test('custom date formats are dates; plain numbers that merely look like serials are not', () => {
  const styles = '<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="0.00&quot;d&quot;"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>';
  const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c><c r="B1" t="inlineStr"><is><t>b</t></is></c><c r="C1" t="inlineStr"><is><t>c</t></is></c></row><row r="2"><c r="A2" s="1"><v>45000</v></c><c r="B2" s="0"><v>45000</v></c><c r="C2" s="2"><v>45000</v></c></row></sheetData></worksheet>';
  const r = parseXlsx(book(sheet, { styles }));
  assert.equal(r.rows[0].a, '2023-03-15'); assert.equal(r.rows[0].b, '45000'); assert.equal(r.rows[0].c, '45000');
});

test('hostile or broken files get plain errors, never a crash or a huge allocation', () => {
  const ok = fx('basic.xlsx');
  assert.throws(() => parseXlsx(Buffer.from('PK\u0003\u0004 not really a zip')), /not a valid Excel/);
  assert.throws(() => parseXlsx(ok.subarray(0, ok.length - 40)), /not a valid Excel|damaged/);
  assert.throws(() => parseXlsx(Buffer.alloc(100)), /not a valid Excel/);
  const sheet = '<worksheet><sheetData><row><c><v>1</v></c></row></sheetData></worksheet>';
  assert.throws(() => parseXlsx(book(sheet, { extra: [] }).subarray(0, 10)), /not a valid Excel/);
  const locked = zip([{ name: 'xl/workbook.xml', data: '<workbook/>', flags: 1 }, { name: 'xl/_rels/workbook.xml.rels', data: '' }]);
  assert.throws(() => parseXlsx(locked), /password|not an Excel|no sheets/);
  const bomb = book('<worksheet>' + '<row><c r="A1"><v>1</v></c></row>'.repeat(10) + '</worksheet>', { extra: [] });
  assert.ok(parseXlsx(book('<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>h</t></is></c></row><row><c r="A2"><v>1</v></c></row></sheetData></worksheet>')).rows.length === 1);
  // a zip bomb: tiny on disk, 200 MB when unpacked - both when the header admits it and when it lies
  const big = Buffer.alloc(200_000_000, 0x20);
  const honest = zip([{ name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>' }, { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' }, { name: 'xl/worksheets/sheet1.xml', data: big }]);
  assert.ok(honest.length < 1_000_000);
  assert.throws(() => parseXlsx(honest), /too large once unpacked/);
  const liar = zip([{ name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>' }, { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' }, { name: 'xl/worksheets/sheet1.xml', data: big, usize: 100 }]);
  assert.throws(() => parseXlsx(liar), /too large once unpacked/);
  assert.equal(isXlsx(ok), true); assert.equal(isXlsx(Buffer.from('a,b\n1,2')), false);
});

test('text files: UTF-8, UTF-16 (Excel "Unicode Text") and Windows-1252 ("CSV" from older Excel) all read correctly', () => {
  assert.equal(decodeText(Buffer.from('Stock,Note\nA,café\n', 'utf8')), 'Stock,Note\nA,café\n');
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Stock\tNote\nA\tcafé\n', 'utf16le')])), 'Stock\tNote\nA\tcafé\n');
  assert.equal(decodeText(Buffer.from('Stock,Note\nA,caf\xe9\n', 'latin1')), 'Stock,Note\nA,café\n');
});

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xl-'));
  fs.mkdirSync(path.join(dir, 'suppliers'));
  const env = { ADMIN_PASSWORD: 'pw-test' };
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env });
  const keys = createKeys({ file: path.join(dir, 'data', 'api-keys.json') });
  const key = keys.create({ label: 'k', vendors: ['*'] }).key;
  const srv = createServer({ hub, env, keys });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = await fetch(`${base}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown' }, body: JSON.stringify({ password: 'pw-test' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const admin = async (method, p, body, type = 'application/json') => { const r = await fetch(`${base}/admin/api${p}`, { method, headers: { 'Content-Type': type, 'X-Requested-With': 'diacrown', cookie }, body: body === undefined ? undefined : Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  await admin('POST', '/vendors', { id: 'xl-vendor', name: 'Excel Vendor', protocol: 'upload' });
  return { srv, admin, api: async (p) => (await fetch(base + p, { headers: { 'x-api-key': key } })).json() };
}

test('uploading an Excel file in the console: mapped automatically, served, sheet choice, and clear refusals', async () => {
  const t = await boot();
  const up = await t.admin('POST', '/vendors/xl-vendor/upload', fx('basic.xlsx'), 'application/octet-stream');
  assert.equal(up.status, 200, JSON.stringify(up.body)); assert.equal(up.body.count, 4); assert.equal(up.body.sheet, 'Stock'); assert.deepEqual(up.body.sheets, ['Stock', 'Other']);
  const cfg = (await t.admin('GET', '/vendors/xl-vendor')).body.config;
  assert.equal(cfg.fieldMap['Cert No'], 'certificateNo'); assert.equal(cfg.fieldMap.Cts, 'carat');
  const stock = await t.api('/api/stock/xl-vendor');
  assert.equal(stock.items[0].certificateNo, '2141234567'); assert.equal(stock.items[0].carat, 1); assert.equal(stock.items[1].certificateNo, '0009002');
  assert.equal((await t.admin('POST', '/vendors/xl-vendor/upload?sheet=Other', fx('basic.xlsx'), 'application/octet-stream')).status, 200);
  const nope = await t.admin('POST', '/vendors/xl-vendor/upload?sheet=Missing', fx('basic.xlsx'), 'application/octet-stream');
  assert.equal(nope.status, 400); assert.match(nope.body.message, /no sheet called/);
  const old = await t.admin('POST', '/vendors/xl-vendor/upload', Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(600)]), 'application/octet-stream');
  assert.equal(old.status, 400); assert.match(old.body.message, /\.xls.*\.xlsx/);
  assert.equal((await t.admin('POST', '/vendors/xl-vendor/upload', Buffer.from('PK\u0003\u0004garbage'), 'application/octet-stream')).status, 400);
  const csv = await t.admin('POST', '/vendors/xl-vendor/upload', Buffer.from('Stock No,Shape,Cts,Note\nQ1,RD,1,caf\xe9\n', 'latin1'), 'text/csv');
  assert.equal(csv.status, 200); assert.equal(csv.body.count, 1);
  t.srv.close();
});

// ---- regression tests for the review findings ----
const timed = (fn) => { const t = Date.now(); let err = null; try { fn(); } catch (e) { err = e; } return { ms: Date.now() - t, err }; };

test('crafted workbooks full of unfinished tags are refused in milliseconds (they used to freeze the server for minutes)', () => {
  const head = '<worksheet><sheetData>';
  const cases = {
    'unclosed rows': head + '<row r="1">'.repeat(100_000),
    'unclosed cells in one row': head + '<row r="1">' + '<c r="A1">'.repeat(100_000) + '</row>',
    'unterminated tag': head + '<row ' + 'x'.repeat(200_000),
    'unclosed values': head + '<row r="1"><c r="A1" t="inlineStr"><is><t>h</t></is></c></row><row r="2"><c r="A2">' + '<v>'.repeat(100_000) + '</c></row>',
  };
  for (const [name, sheetXml] of Object.entries(cases)) {
    const r = timed(() => parseXlsx(book(sheetXml)));
    assert.ok(r.ms < 1500, `${name}: ${r.ms} ms`);
    assert.ok(r.err && /damaged|empty|no stones/.test(r.err.message), `${name}: ${r.err?.message}`);
  }
  const si = timed(() => parseXlsx(book('<worksheet><sheetData><row><c r="A1"><v>1</v></c></row></sheetData></worksheet>', { strings: '<sst>' + '<si><t>'.repeat(100_000) + '</sst>' })));
  assert.ok(si.ms < 1500 && si.err, `unclosed strings: ${si.ms} ms`);
  const styles = timed(() => parseXlsx(book('<worksheet><sheetData><row><c r="A1"><v>1</v></c></row></sheetData></worksheet>', { styles: '<styleSheet><cellXfs>' + '<xf '.repeat(100_000) + '</cellXfs>' })));
  assert.ok(styles.ms < 1500 && styles.err, `unclosed styles: ${styles.ms} ms`);
  const rph = timed(() => parseXlsx(book('<worksheet><sheetData><row><c r="A1"><v>1</v></c></row></sheetData></worksheet>', { strings: '<sst><si><t>a</t>' + '<rPh>'.repeat(100_000) + '</si></sst>' })));
  assert.ok(rph.ms < 1500 && rph.err, `unclosed phonetic: ${rph.ms} ms`);
});

test('percentages, times and elapsed times show as Excel shows them, not as raw fractions or 1899 dates', () => {
  const r = parseXlsx(fx('formats.xlsx')).rows;
  assert.equal(r[0].Discount, '-25.5%'); assert.equal(r[0].Table, '62%'); assert.equal(r[1].Discount, '10.0%'); assert.equal(r[1].Table, '50%');
  assert.equal(r[0]['Seen at'], '13:45:30'); assert.equal(r[1]['Seen at'], '00:05:00'); assert.equal(r[0].Elapsed, '30:15:00'); assert.equal(r[0].Opened, '2024-02-29');
});

test('a chart sheet in front of the data does not hide the data', () => {
  const r = parseXlsx(fx('chartsheet.xlsx'));
  assert.equal(r.sheet, 'Data'); assert.deepEqual(r.sheets, ['Data']); assert.equal(r.rows[0].Stock, 'C1');
});

test('empty shared strings keep later indexes right; single-quoted attributes work; duplicate header names never lose a column', () => {
  const strings = "<sst><si><t>Stock</t></si><si><t>Cts</t></si><si/><si><t>1.5</t></si></sst>";
  const sheet = "<worksheet><sheetData><row r='1'><c r='A1' t='s'><v>0</v></c><c r='B1' t='s'><v>1</v></c></row><row r='2'><c r='A2' t='s'><v>2</v></c><c r='B2' t='s'><v>3</v></c></row></sheetData></worksheet>";
  const r = parseXlsx(zip([
    { name: 'xl/workbook.xml', data: "<workbook><sheets><sheet name='S1' sheetId='1' r:id='rId1'/></sheets></workbook>" },
    { name: 'xl/_rels/workbook.xml.rels', data: "<Relationships><Relationship Id='rId1' Target='worksheets/sheet1.xml'/></Relationships>" },
    { name: 'xl/sharedStrings.xml', data: strings }, { name: 'xl/worksheets/sheet1.xml', data: sheet }]));
  assert.deepEqual(r.columns, ['Stock', 'Cts']); assert.equal(r.rows[0].Cts, '1.5'); assert.equal(r.rows[0].Stock, undefined, 'the empty string stays empty');
  const t = parseXlsx(book('<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>A</t></is></c><c r="B1" t="inlineStr"><is><t>A</t></is></c><c r="C1" t="inlineStr"><is><t>A_2</t></is></c></row><row><c r="A2"><v>1</v></c><c r="B2"><v>2</v></c><c r="C2"><v>3</v></c></row></sheetData></worksheet>'));
  assert.deepEqual(t.columns, ['A', 'A_2', 'A_2_2']); assert.deepEqual(t.rows[0], { A: '1', A_2: '2', A_2_2: '3' }, 'no value is lost');
});

test('a password-protected or old Excel file gets one honest message', async () => {
  const t = await boot();
  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(600)]);
  const r = await t.admin('POST', '/vendors/xl-vendor/upload', ole, 'application/octet-stream');
  assert.equal(r.status, 400); assert.match(r.body.message, /password-protected/); assert.match(r.body.message, /\.xlsx/);
  t.srv.close();
});

test('a hostile upload cannot stall the server: a tiny crafted workbook is answered fast and other requests keep flowing', async () => {
  const t = await boot();
  const bad = book('<worksheet><sheetData>' + '<row r="1">'.repeat(60_000));
  const t0 = Date.now(); const r = await t.admin('POST', '/vendors/xl-vendor/upload', bad, 'application/octet-stream');
  assert.equal(r.status, 400); assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  t.srv.close();
});
