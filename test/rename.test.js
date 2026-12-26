// Column renames ("field mapping") are worked out all at once: order never matters and no vendor column is ever silently overwritten or lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/hub.js';

async function run(rows, map, { markup = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ren-'));
  fs.mkdirSync(path.join(dir, 'suppliers', 'v1'), { recursive: true }); fs.mkdirSync(path.join(dir, 'snap'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'v1', 'supplier.json'), JSON.stringify({ id: 'v1', name: 'V1', status: 'live', protocol: 'rest', endpoint: 'https://x.example/a', rest: { method: 'GET', auth: { type: 'none' } }, fieldMap: map }));
  fs.writeFileSync(path.join(dir, 'snap', 'v1.json'), JSON.stringify({ supplier: 'v1', fetchedAt: new Date().toISOString(), format: 'json', count: rows.length, fields: Object.keys(rows[0]), rows }));
  const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env: {}, fetchImpl: async () => { throw new Error('no network in this test'); } });
  if (markup) hub.setPricing({ global: { type: 'percent', value: 10 } });
  return (await hub.getStock('v1')).items;
}

test('rename: two columns can swap names, in either order', async () => {
  assert.deepEqual(await run([{ a: 1, b: 2 }], { a: 'b', b: 'a' }), [{ b: 1, a: 2 }]);
  assert.deepEqual(await run([{ a: 1, b: 2 }], { b: 'a', a: 'b' }), [{ b: 1, a: 2 }]);
});

test('rename: a chain a -> b -> c works when c is free, and nothing is lost when c is taken', async () => {
  assert.deepEqual(await run([{ a: 'A', b: 'B' }], { a: 'b', b: 'c' }), [{ b: 'A', c: 'B' }]);
  assert.deepEqual(await run([{ a: 'A', b: 'B', c: 'C' }], { a: 'b', b: 'c' }), [{ a: 'A', b: 'B', c: 'C' }], 'b -> c is refused, so a -> b is refused too: nothing overwritten');
});

test('rename: a missing source in some rows, and a taken target, never lose data', async () => {
  assert.deepEqual(await run([{ a: 'A1', b: 'B1' }, { b: 'B2' }], { a: 'b', b: 'c' }), [{ b: 'A1', c: 'B1' }, { c: 'B2' }]);
  assert.deepEqual(await run([{ a: 'A1', b: 'B1' }, { b: 'B2' }], { a: 'b' }), [{ a: 'A1', b: 'B1' }, { b: 'B2' }]);
});

test('rename: a target column that exists only in a later row is protected in every row', async () => {
  assert.deepEqual(await run([{ a: 'A1' }, { a: 'A2', b: 'B2' }], { a: 'b' }), [{ a: 'A1' }, { a: 'A2', b: 'B2' }]);
});

test('rename: a self-entry (x -> x) in a hand-edited file does not make x look free', async () => {
  assert.deepEqual(await run([{ a: 'A', b: 'B' }], { a: 'b', b: 'b' }), [{ a: 'A', b: 'B' }]);
});

test('rename: with a markup active, a rename onto the price column is refused, its source is dropped, and other columns survive', async () => {
  const [one] = await run([{ a: 5, pricePerCarat: 100, carat: 1 }], { a: 'pricePerCarat' }, { markup: true });
  assert.equal(one.pricePerCarat, 110); assert.ok(!('a' in one), 'the raw column is not published');
  const [two] = await run([{ a: 5, b: 7, pricePerCarat: 100, carat: 1 }], { a: 'pricePerCarat', b: 'a' }, { markup: true });
  assert.equal(two.pricePerCarat, 110); assert.equal(two.b, 7, 'b is kept: b -> a was refused because a is not moving');
});
