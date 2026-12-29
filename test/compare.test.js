import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyse, findings, render, has } from '../src/compare.js';
import { createHub } from '../src/hub.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const good = (n, o = {}) => Array.from({ length: n }, (_, i) => ({
  stockId: `G${i}`, shape: 'ROUND', carat: 0.5 + i / 100, color: 'F', clarity: 'VS1', cut: 'EX', polish: 'EX', symmetry: 'EX', fluorescence: 'NONE', lab: 'GIA',
  certificateNo: `${1000 + i}`, certificateUrl: `https://x.test/c${i}`, pricePerCarat: 1000 + i, totalPrice: Math.round((1000 + i) * (0.5 + i / 100)),
  rapPrice: 2000, discount: -50, measurements: '5.1*5.1*3.1', depthPct: 61, tablePct: 57, ratio: 1, imageUrl: `https://x.test/i${i}`, videoUrl: `https://x.test/v${i}`, ...o,
}));
const without = (rows, ...keys) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k))));
const three = (c) => ({ a: analyse(good(30)), b: analyse(good(30)), c: analyse(c) });
const serious = (list) => list.filter((f) => f.level === 'problem' || f.level === 'warn');

test('has(): blanks, placeholders and zeros that mean "unknown" do not count; real values (and a 0 discount, and NONE) do', () => {
  for (const v of [undefined, null, '', '  ', 'N/A', 'n/a', 'NA', '-', '--', 'null', '?', 0, '0', '0.00', '0*0*0', NaN, Infinity, false, true, [], {}]) assert.equal(has(v, 'imageUrl'), false, JSON.stringify(v));
  for (const v of ['NONE', 'ROUND', 'https://x.test/a', 5.1, '5.1*5.1*3.1', 'A1']) assert.equal(has(v, 'fluorescence'), true, String(v));
  assert.equal(has(0, 'discount'), true); assert.equal(has('0', 'discount'), true);
});

test('analyse: completeness, numeric quality, words used, price spread, price x carat check', () => {
  const rows = good(20);
  rows[0].lab = ''; rows[1].pricePerCarat = 'abc'; rows[2].stockId = 'G3'; rows[4].imageUrl = 'N/A';
  const a = analyse(rows);
  assert.equal(a.count, 20); assert.equal(a.fill.lab, 95); assert.equal(a.fill.shape, 100); assert.equal(a.fill.imageUrl, 95);
  assert.deepEqual(a.numericBad.pricePerCarat, { filled: 20, bad: 1 }); assert.deepEqual(a.numericBad.carat, { filled: 20, bad: 0 });
  assert.equal(a.dupIds, 1); assert.deepEqual(a.vocab.shape.top, ['ROUND']);
  assert.equal(a.price.min, 1000); assert.ok(a.price.max >= 1019);
  assert.ok(a.totalCheck.checked >= 17 && a.totalCheck.ok === a.totalCheck.checked);
  assert.equal(a.discount.negShare, 1); assert.equal(a.discount.median, -50);
  assert.equal(analyse([]).count, 0);
});

test('analyse: a very large vendor (200,000 stones) does not overflow the stack', () => {
  const big = Array.from({ length: 200000 }, (_, i) => ({ stockId: `B${i}`, carat: 1, pricePerCarat: 500 + (i % 1000) }));
  const a = analyse(big);
  assert.equal(a.count, 200000); assert.equal(a.price.min, 500); assert.equal(a.price.max, 1499);
});

test('findings: a healthy set is quiet; no price, or a half-empty key column, is flagged even against ONE other vendor', () => {
  assert.deepEqual(serious(findings({ a: analyse(good(30)), b: analyse(good(30)), c: analyse(good(30)) })), []);
  const noPrice = findings(three(without(good(30), 'pricePerCarat', 'totalPrice'))).filter((x) => x.id === 'c');
  assert.ok(noPrice.some((x) => x.level === 'problem' && /no usable price per carat/.test(x.text)), JSON.stringify(noPrice));
  assert.ok(noPrice.some((x) => /^pricePerCarat is filled for 0%/.test(x.text)));
  const one = findings({ a: analyse(good(30)), c: analyse(without(good(30), 'carat', 'shape')) }).filter((x) => x.id === 'c');
  assert.ok(one.some((x) => x.level === 'problem' && /^carat is filled for 0% .*1 of the 1 vendor compared with has it/.test(x.text)), JSON.stringify(one));
  const half = good(40).map((r, i) => (i % 20 < 9 ? { ...r, carat: '', shape: '' } : r)); // 45% blank
  const f = findings(three(half)).filter((x) => x.id === 'c');
  assert.ok(f.some((x) => x.level === 'warn' && /^carat is filled for 55%/.test(x.text)), JSON.stringify(f));
  assert.ok(f.some((x) => x.level === 'warn' && /^shape is filled for 55%/.test(x.text)));
  assert.equal(findings(three([])).filter((x) => x.id === 'c')[0].text, 'no stones saved');
});

test('findings: a column only ONE of the others has is not blamed on you; placeholders do not count as data', () => {
  assert.ok(!findings({ a: analyse(good(30)), b: analyse(without(good(30), 'discount')), c: analyse(without(good(30), 'discount')) }).some((x) => x.id === 'b' && /discount/.test(x.text)));
  const gap = findings({ a: analyse(good(30)), b: analyse(good(30)), c: analyse(without(good(30), 'discount')) }).filter((x) => x.id === 'c' && /^discount/.test(x.text));
  assert.equal(gap.length, 1); assert.equal(gap[0].level, 'gap');
  const dummy = good(30).map((r) => ({ ...r, imageUrl: 'N/A', videoUrl: '-', certificateUrl: 'null', depthPct: 0, tablePct: 0, ratio: '0.00', measurements: '0*0*0' }));
  const f = findings(three(dummy)).filter((x) => x.id === 'c').map((x) => x.text.split(' ')[0]);
  for (const k of ['imageUrl', 'videoUrl', 'certificateUrl', 'depthPct', 'tablePct', 'ratio', 'measurements']) assert.ok(f.includes(k), `${k} should be reported as empty: ${f}`);
});

test('findings: text instead of numbers is counted exactly; totals that do not add up are a warning with the rounding caveat', () => {
  const rows = good(1000); rows[3].carat = 'abc'; rows[9].carat = 'x';
  const t = findings(three(rows)).find((x) => x.id === 'c' && x.level === 'problem');
  assert.equal(t.text, 'carat is text instead of a number on 2 of 1000 stones');
  const off = good(30).map((r) => ({ ...r, totalPrice: r.totalPrice * 3 }));
  const w = findings(three(off)).find((x) => x.id === 'c' && /equals the total price/.test(x.text));
  assert.equal(w.level, 'warn'); assert.match(w.text, /rounds prices up/);
});

test('findings: different words -> one note; same grades in other proportions -> none; discount sign; a different price level is only info', () => {
  const rd = findings({ a: analyse(good(30)), b: analyse(good(30, { shape: 'RD' })) }).filter((x) => x.level === 'info');
  assert.equal(rd.length, 1); assert.match(rd[0].text, /^shape: vendors write it with different words \(a uses ROUND; b uses RD\)/);
  const grades = ['FL', 'IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2', 'I1', 'I2', 'I3', 'SI3'];
  const mixA = good(60).map((r, i) => ({ ...r, clarity: grades[i % 12] })), mixB = good(60).map((r, i) => ({ ...r, clarity: grades[(i * 7 + (i > 55 ? 1 : 0)) % 12] }));
  assert.deepEqual(findings({ a: analyse(mixA), b: analyse(mixB) }).filter((x) => /^clarity/.test(x.text)), [], 'same 12 words, different proportions: not a difference');
  const sign = findings({ a: analyse(good(30)), b: analyse(good(30, { discount: 50 })) }).find((x) => /discount sign differs/.test(x.text));
  assert.equal(sign.level, 'warn'); assert.equal(sign.id, null);
  const cheap = findings(three(good(30).map((r) => ({ ...r, pricePerCarat: Math.round(r.pricePerCarat / 8), totalPrice: Math.round(r.totalPrice / 8) })))).find((x) => x.id === 'c' && /median price per carat/.test(x.text));
  assert.equal(cheap.level, 'info'); assert.match(cheap.text, /lab-grown/);
});

test('findings: vendors that are not live are measured against the live ones and never count as one of them', () => {
  const junk = analyse(good(30, { pricePerCarat: 9, totalPrice: 5 }));
  const reports = { a: analyse(good(30)), b: analyse(good(30)), junk };
  assert.deepEqual(serious(findings(reports, ['a', 'b'])).filter((x) => x.id === 'a' || x.id === 'b'), [], 'junk must not change what is flagged for the live vendors');
  assert.ok(findings(reports, ['a', 'b']).some((x) => x.id === 'junk' && /median price per carat 9/.test(x.text)));
});

test('render: sections, the "measured against" line, no per-stone values', () => {
  const reports = { alpha: analyse(good(15)), beta: analyse(good(15, { shape: 'RD' })), test: analyse(good(15, { discount: -40 })) };
  const out = render(reports, { alpha: 'Alpha Gems', beta: 'Beta Co', test: 'Test Co [unverified]' }, { refIds: ['alpha', 'beta'] });
  for (const h of ['HOW COMPLETE EACH FIELD IS', 'PRICE PER CARAT', 'DISCOUNT: median', 'THE WORDS EACH VENDOR USES', 'EXTRA COLUMNS', 'WHAT TO LOOK AT']) assert.ok(out.includes(h), h);
  assert.match(out, /Each vendor is measured against: Alpha Gems, Beta Co/);
  assert.match(out, /Test Co \[unverified\] \(15 stones\)/); assert.match(out, /median -40, 100% negative/);
  assert.ok(!/\bG\d+\b|x\.test/.test(out), 'no per-stone values may appear');
  assert.match(render({}), /No saved stock found/);
});

test('compare command: any status, no vendor call, no secrets; reports a damaged file, unknown ids and --help; one vendor cannot stop the rest', async () => {
  const stone = (i, withPrice) => ({ StockNo: `S${i}`, Shape: 'ROUND', Carat: 0.5 + i / 100, Color: 'F', Clarity: 'VS1', ...(withPrice ? { NetRate: 1000 + i } : { RapPct: -40 }) });
  let calls = 0;
  const srv = http.createServer((req, res) => { calls++; const withPrice = req.url.startsWith('/a'); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(Array.from({ length: 15 }, (_, i) => stone(i, withPrice)))); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp-'));
    const shipped = JSON.parse(fs.readFileSync(path.join(ROOT, 'suppliers', 'm-suresh', 'supplier.json'), 'utf8'));
    for (const [id, p] of [['vendor-a', '/a'], ['vendor-b', '/b'], ['vendor-c', '/a'], ['vendor-d', '/a']]) {
      fs.mkdirSync(path.join(dir, 'suppliers', id), { recursive: true });
      fs.writeFileSync(path.join(dir, 'suppliers', id, 'supplier.json'), JSON.stringify({ ...shipped, id, name: id.toUpperCase(), endpoint: `${base}${p}`, status: 'unverified' }));
    }
    const opts = { suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {} };
    const hub = createHub(opts);
    assert.equal(hub.stonesFor('vendor-a'), null, 'nothing saved yet');
    await hub.getStock('vendor-a'); await hub.getStock('vendor-b');
    fs.writeFileSync(path.join(dir, 'data', 'snapshots', 'vendor-c.json'), '{"rows":['); // a damaged saved file; vendor-d was never fetched
    const a = hub.stonesFor('vendor-a');
    assert.equal(a.items.length, 15); assert.equal(a.status, 'unverified');
    assert.equal(createHub(opts).stonesFor('vendor-c').unreadable, true);
    const before = calls;
    const env = { ...process.env, DATA_DIR: path.join(dir, 'data'), SUPPLIERS_DIR: path.join(dir, 'suppliers'), ENV_FILE: path.join(dir, '.env') };
    const run = (...args) => spawnSync(process.execPath, ['src/cli.js', 'compare', ...args], { cwd: ROOT, encoding: 'utf8', env });
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(calls, before, 'compare must not call any vendor');
    assert.match(r.stdout, /VENDOR-A \[unverified\] \(15 stones\)/); assert.match(r.stdout, /VENDOR-B \[unverified\] \(15 stones\)/);
    assert.match(r.stdout, /NOT INCLUDED[\s\S]*No saved stock yet[^\n]*VENDOR-D/); assert.match(r.stdout, /VENDOR-C: its saved data could not be read/);
    assert.ok(!/\bS\d+\b/.test(r.stdout), 'no stone id in the output');
    const one = run('vendor-a'); assert.match(one.stdout, /VENDOR-A/); assert.ok(!/VENDOR-B/.test(one.stdout));
    const typo = run('vendor-a', 'venuss'); assert.equal(typo.status, 1); assert.match(typo.stderr, /Unknown vendor id: venuss/); assert.match(typo.stderr, /Known ids: vendor-a/);
    const help = run('--help'); assert.equal(help.status, 0); assert.match(help.stdout, /Usage: node src\/cli\.js compare/);
    assert.equal(run('--wat').status, 1);
  } finally { srv.close(); }
});
