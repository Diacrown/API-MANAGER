import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, CsvError } from '../src/csv.js';
import { code, verify, base32, unbase32, newSecret } from '../src/totp.js';

test('csv: comma, semicolon, tab and BOM; quotes, embedded commas and line breaks; blank lines skipped', () => {
  const a = parseCsv('\ufeffStock,Shape,Remarks\r\nA1,RD,"nice, clean"\r\n\r\nA2,"PS","line1\nline2"\r\n');
  assert.deepEqual(a.rows, [{ Stock: 'A1', Shape: 'RD', Remarks: 'nice, clean' }, { Stock: 'A2', Shape: 'PS', Remarks: 'line1\nline2' }]);
  assert.equal(parseCsv('a;b\n1;2\n').delimiter, ';');
  assert.deepEqual(parseCsv('a\tb\n1\t2\n').rows, [{ a: '1', b: '2' }]);
  assert.deepEqual(parseCsv('a,b\n"say ""hi""",2').rows, [{ a: 'say "hi"', b: '2' }]);
});

test('csv: empty cells are left out, headers cleaned and de-duplicated, ragged rows tolerated', () => {
  const r = parseCsv(' Stock , ,Stock\nA1,x,y\nA2\n,,\n');
  assert.deepEqual(r.columns, ['Stock', 'column2', 'Stock_2']);
  assert.deepEqual(r.rows, [{ Stock: 'A1', column2: 'x', Stock_2: 'y' }, { Stock: 'A2' }]);
});

test('csv: unusable files get a plain message', () => {
  for (const [bad, re] of [['', /empty/], ['a,b\n', /at least one/], ['a,b\n,\n', /no stones/], ['PK\u0003\u0004\u0000\u0000xl/', /binary|xlsx/], ['a,b\n"open,1\n', /never closed/], ['__proto__,b\n1,2', /reserved/], [42, /not text/]])
    assert.throws(() => parseCsv(bad), (e) => e instanceof CsvError && re.test(e.message), String(bad).slice(0, 20));
  assert.throws(() => parseCsv(`a\n${'x'.repeat(6000)}\n`), /longer than 5000/);
  assert.throws(() => parseCsv(`${Array.from({ length: 201 }, (_, i) => `c${i}`).join(',')}\n1\n`), /columns/);
});

test('csv: a prototype-polluting header cannot change Object.prototype', () => {
  assert.throws(() => parseCsv('constructor,b\n1,2'));
  assert.equal({}.polluted, undefined);
});

test('totp matches the RFC 6238 test vectors (SHA-1, 6 digits)', () => {
  const secret = base32(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  for (const [t, want] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']]) assert.equal(code(secret, t * 1000), want, `t=${t}`);
  assert.deepEqual([...unbase32(secret)], [...Buffer.from('12345678901234567890')]);
});

test('totp verify: drift of one step, no reuse, wrong/odd input refused', () => {
  const s = newSecret(), t = 1_900_000_000_000;
  assert.match(s, /^[A-Z2-7]{32}$/);
  const c = verify(s, code(s, t), t);
  assert.equal(typeof c, 'number');
  assert.equal(verify(s, code(s, t), t, c), null, 'the same code cannot be used twice');
  assert.ok(verify(s, code(s, t - 30_000), t) !== null, 'previous step accepted');
  assert.equal(verify(s, code(s, t - 90_000), t), null, 'three steps old refused');
  for (const bad of ['', '12345', '1234567', 'abcdef', null, undefined, '12 34 5x']) assert.equal(verify(s, bad, t), null);
  assert.ok(verify(s, ` ${code(s, t).slice(0, 3)} ${code(s, t).slice(3)} `, t) !== null, 'spaces in the typed code are fine');
});
