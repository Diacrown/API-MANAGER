// Markup: a global setting, a per-vendor override, applied when stock is read (the stored vendor prices are never changed).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../src/hub.js';

const ROWS = [
  { Stock: 'A1', Ct: 1.5, Rate: 1000, Amount: 1500, RapRate: 2000, Disc: -50, NetCost: 1500, Shape: 'RD' },
  { Stock: 'A2', Ct: 2, Rate: 0, Amount: 0, RapRate: 2000, Disc: 0, NetCost: 0, Shape: 'OV' },       // vendor "no price" placeholders
  { Stock: 'A3', Ct: 1, Rate: '1,200.50', Amount: '1,200.50', RapRate: 3000, Disc: 'n/a', NetCost: 1200, Shape: 'PS' }, // text numbers, odd discount
];
const MAP = { Stock: 'stockId', Ct: 'carat', Rate: 'pricePerCarat', Amount: 'totalPrice', RapRate: 'rapPrice', Disc: 'discount' };

function rig(vendors = ['v1', 'v2']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'price-'));
  for (const id of vendors) {
    fs.mkdirSync(path.join(dir, 'suppliers', id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'suppliers', id, 'supplier.json'), JSON.stringify({ id, name: id.toUpperCase(), status: 'live', protocol: 'rest', endpoint: 'https://x.example/a', rest: { method: 'GET', auth: { type: 'none' } }, fieldMap: MAP }));
    fs.mkdirSync(path.join(dir, 'data', 'snapshots'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', 'snapshots', `${id}.json`), JSON.stringify({ supplier: id, fetchedAt: new Date().toISOString(), format: 'json', count: ROWS.length, fields: Object.keys(ROWS[0]), rows: ROWS }));
  }
  const mk = () => createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {} });
  return { dir, hub: mk(), mk };
}
const stock = async (hub, id) => (await hub.getStock(id)).items;

test('no markup by default: prices are exactly what the vendor sent', async () => {
  const { hub } = rig();
  const [a] = await stock(hub, 'v1');
  assert.equal(a.pricePerCarat, 1000); assert.equal(a.totalPrice, 1500);
  assert.deepEqual(hub.getPricing().global, { type: 'none', value: 0 });
});

test('global percent markup applies to every vendor, to price per carat and total, and the discount follows', async () => {
  const { hub } = rig();
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  for (const id of ['v1', 'v2']) {
    const [a, zero, text] = await stock(hub, id);
    assert.equal(a.pricePerCarat, 1100); assert.equal(a.totalPrice, 1650);
    assert.equal(a.discount, -45, 'discount recomputed against the list price: 1100/2000-1');
    assert.equal(zero.pricePerCarat, 0, 'a zero placeholder stays zero'); assert.equal(zero.totalPrice, 0);
    assert.equal(text.pricePerCarat, 1320.55); assert.equal(text.totalPrice, 1320.55);
    assert.ok(!('discount' in text), 'a discount that cannot be recomputed is removed, not left to reveal the cost');
  }
  assert.equal(hub.summary(hub.get('v1')).markup.source, 'global');
});

test('a vendor can override the global markup, or be given none', async () => {
  const { hub } = rig();
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  hub.update('v1', { pricing: { mode: 'custom', markup: { type: 'percent', value: 25 } } });
  hub.update('v2', { pricing: { mode: 'custom', markup: { type: 'none' } } });
  assert.equal((await stock(hub, 'v1'))[0].pricePerCarat, 1250);
  assert.equal((await stock(hub, 'v2'))[0].pricePerCarat, 1000, 'v2 is set to no markup even though the global one is 10%');
  assert.deepEqual([hub.summary(hub.get('v1')).markup.source, hub.summary(hub.get('v2')).markup.source], ['vendor', 'vendor']);
  hub.update('v1', { pricing: { mode: 'global' } });
  assert.equal((await stock(hub, 'v1'))[0].pricePerCarat, 1100, 'back to following the global markup');
});

test('dollars-per-carat markup: total grows by markup x carat', async () => {
  const { hub } = rig();
  hub.setPricing({ global: { type: 'perCarat', value: 100 } });
  const [a] = await stock(hub, 'v1');
  assert.equal(a.pricePerCarat, 1100); assert.equal(a.totalPrice, 1650, '1500 + 100 x 1.5ct');
});

test('the saved vendor prices are never changed, and a change takes effect with no refetch', async () => {
  const { hub, dir } = rig();
  hub.setPricing({ global: { type: 'percent', value: 50 } });
  assert.equal((await stock(hub, 'v1'))[0].pricePerCarat, 1500);
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'snapshots', 'v1.json'), 'utf8'));
  assert.equal(raw.rows[0].Rate, 1000, 'snapshot still holds the cost price');
  hub.setPricing({ global: { type: 'percent', value: 5 } });
  assert.equal((await stock(hub, 'v1'))[0].pricePerCarat, 1050);
  assert.equal(hub.exportCsv('v1').split('\n')[1].includes('1050'), true, 'the CSV export is marked up too');
});

test('settings are saved to disk and survive a restart', () => {
  const { hub, mk } = rig();
  hub.setPricing({ global: { type: 'percent', value: 12.5 } });
  assert.deepEqual(mk().getPricing().global, { type: 'percent', value: 12.5 });
});

test('columns can be hidden so a cost-price column is not published', async () => {
  const { hub } = rig();
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  const o = hub.pricingOverview().vendors[0];
  assert.deepEqual(o.otherPriceColumns, ['NetCost'], 'unmapped price-like column is flagged'); assert.deepEqual(o.priceMapped, { pricePerCarat: true, totalPrice: true });
  assert.ok('NetCost' in (await stock(hub, 'v1'))[0]);
  hub.update('v1', { pricing: { mode: 'global', hide: ['NetCost'] } });
  const [a] = await stock(hub, 'v1');
  assert.ok(!('NetCost' in a)); assert.deepEqual(hub.pricingOverview().vendors[0].hidden, ['NetCost']);
  assert.ok(!(await hub.getStock('v1')).fields.includes('NetCost'));
});

test('validation: markup must be a sensible number', () => {
  const { hub } = rig();
  for (const bad of [{ type: 'percent', value: -5 }, { type: 'percent', value: 'abc' }, { type: 'percent', value: 5000 }, { type: 'percent', value: '' }, { type: 'wat', value: 1 }, { type: 'perCarat', value: 1e9 }]) {
    assert.throws(() => hub.setPricing({ global: bad }), /Global markup/, JSON.stringify(bad));
    assert.throws(() => hub.update('v1', { pricing: { mode: 'custom', markup: bad } }), /markup/i);
  }
  assert.throws(() => hub.update('v1', { pricing: { mode: 'sometimes' } }), /global or custom/);
  assert.throws(() => hub.update('v1', { pricing: { mode: 'global', hide: [1] } }), /column names/);
  assert.equal(hub.getPricing().global.type, 'none', 'nothing was saved by the rejected calls');
});

test('preview uses the same maths as the live feed', () => {
  const { hub } = rig();
  assert.deepEqual(hub.previewMarkup({ markup: { type: 'percent', value: 20 }, item: { pricePerCarat: 500, totalPrice: 1000, carat: 2 } }), { pricePerCarat: 600, totalPrice: 1200, carat: 2 });
});

// ---- regression tests for the review of this feature ----
const customRig = (rows, map, vendorExtra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'price-'));
  fs.mkdirSync(path.join(dir, 'suppliers', 'v1'), { recursive: true }); fs.mkdirSync(path.join(dir, 'data', 'snapshots'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'suppliers', 'v1', 'supplier.json'), JSON.stringify({ id: 'v1', name: 'V1', status: 'live', protocol: 'rest', endpoint: 'https://x.example/a', rest: { method: 'GET', auth: { type: 'none' } }, fieldMap: map, ...vendorExtra }));
  fs.writeFileSync(path.join(dir, 'data', 'snapshots', 'v1.json'), JSON.stringify({ supplier: 'v1', fetchedAt: new Date().toISOString(), format: 'json', count: rows.length, fields: Object.keys(rows[0] ?? {}), rows }));
  const mk = () => createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'data', 'snapshots'), envFile: path.join(dir, '.env'), env: {} });
  return { dir, hub: mk(), mk };
};
const PM = { Ct: 'carat', Rate: 'pricePerCarat', Amount: 'totalPrice' };

test('public feed fails closed: markup set but price columns not mapped -> 503, never the vendor prices', async () => {
  const { hub } = customRig([{ Ct: 1, Rate: 1000, Amount: 1000, NetCost: 900 }], {});
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  await assert.rejects(() => hub.getStock('v1', { forPublic: true }), (e) => e.code === 'pricing_not_ready' && e.status === 503);
  assert.equal((await hub.getStock('v1')).items[0].Rate, 1000, 'the admin console can still see the data to fix the mapping');
  hub.update('v1', { fieldMap: PM });
  assert.equal((await hub.getStock('v1', { forPublic: true })).items[0].pricePerCarat, 1100);
  hub.setPricing({ global: { type: 'none' } });
  const raw = customRig([{ Ct: 1, Rate: 1000 }], {}); // no markup configured: nothing to block
  assert.equal((await raw.hub.getStock('v1', { forPublic: true })).items[0].Rate, 1000);
});

test('a damaged or invalid pricing.json blocks the feed instead of selling at cost; a missing one means no markup', async () => {
  const { hub, dir, mk } = customRig([{ Ct: 1, Rate: 1000, Amount: 1000 }], PM);
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  const file = path.join(dir, 'data', 'pricing.json');
  for (const bad of ['{"global":{"type":"percent","value":10', '{"global":{"type":"percent","value":1500}}']) {
    fs.writeFileSync(file, bad);
    const h2 = mk();
    await assert.rejects(() => h2.getStock('v1', { forPublic: true }), (e) => e.code === 'pricing_not_ready');
    assert.match(h2.pricingOverview().problem, /pricing\.json/);
    fs.writeFileSync(file, JSON.stringify({ global: { type: 'percent', value: 10 } })); // fixed: works again without a restart
    assert.equal((await h2.getStock('v1', { forPublic: true })).items[0].pricePerCarat, 1100);
  }
  fs.rmSync(file);
  assert.equal((await mk().getStock('v1', { forPublic: true })).items[0].pricePerCarat, 1000);
});

test('a hand-edited vendor markup that is invalid blocks that vendor', async () => {
  const { hub } = customRig([{ Ct: 1, Rate: 1000, Amount: 1000 }], PM, { pricing: { mode: 'custom', markup: { type: 'perCarat', value: '100x' } } });
  await assert.rejects(() => hub.getStock('v1', { forPublic: true }), (e) => e.code === 'pricing_not_ready');
});

test('a price column missing from the first 50 rows is still mapped and marked up', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => (i < 50 ? { Name: `x${i}`, Ct: 1 } : { Name: `x${i}`, Ct: 1, Rate: 1000, Amount: 1000 }));
  const { hub } = customRig(rows, PM);
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  const items = (await hub.getStock('v1', { forPublic: true })).items;
  assert.equal(items[55].pricePerCarat, 1100); assert.ok(!('Rate' in items[55]));
});

test('prices written as text are marked up or removed, never published at cost', async () => {
  const rows = [{ Ct: 1, Rate: '$1,000', Amount: 'USD 1000' }, { Ct: 1, Rate: { v: 1000 }, Amount: [1000] }, { Ct: 1, Rate: -1000, Amount: '1e3' }, { Ct: 1, Rate: '1200,50', Amount: '1200,50' }, { Ct: 1, Rate: 'N/A', Amount: '' }];
  const { hub } = customRig(rows, PM);
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  const [a, b, c, d, e] = (await hub.getStock('v1')).items;
  assert.deepEqual([a.pricePerCarat, a.totalPrice], [1100, 1100]);
  assert.ok(!('pricePerCarat' in b) && !('totalPrice' in b), 'objects/arrays are removed');
  assert.ok(!('pricePerCarat' in c) && c.totalPrice === 1100, 'a negative price is removed');
  assert.deepEqual([d.pricePerCarat, d.totalPrice], [1320.55, 1320.55], 'decimal comma');
  assert.deepEqual([e.pricePerCarat, e.totalPrice], ['N/A', ''], 'plain "no price" text stays');
});

test('a refused rename of a price column does not leave the cost column behind', async () => {
  const { hub } = customRig([{ Ct: 1, pricePerCarat: 1200, Rate: 1000, Amount: 1000 }], { Rate: 'pricePerCarat', Amount: 'totalPrice' });
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  const [a] = (await hub.getStock('v1')).items;
  assert.equal(a.pricePerCarat, 1320); assert.ok(!('Rate' in a));
});

test('hidden columns stay hidden after a rename or a different spelling; stale entries are reported', async () => {
  const { hub } = customRig([{ Ct: 1, Rate: 1000, Amount: 1000, NetCost: 900 }], PM);
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  hub.update('v1', { pricing: { mode: 'global', hide: ['netcost'] } });
  assert.ok(!('NetCost' in (await hub.getStock('v1')).items[0]), 'case-insensitive');
  hub.update('v1', { fieldMap: { ...PM, NetCost: 'cost_usd' } });
  assert.ok(!('cost_usd' in (await hub.getStock('v1')).items[0]), 'still hidden after being renamed');
  hub.update('v1', { pricing: { mode: 'global', hide: ['Gone'] } });
  assert.deepEqual(hub.pricingOverview().vendors[0].staleHidden, ['Gone']);
});

test('broader price detection: ppc, dcaret, tot, cash are flagged, and columns beyond row 50 are seen', () => {
  const rows = Array.from({ length: 60 }, (_, i) => (i < 55 ? { Ct: 1, Rate: 1 } : { Ct: 1, Rate: 1, PPC: 9, Dcaret: 9, Tot: 9, Cash: 9, Shape: 'RD' }));
  const { hub } = customRig(rows, PM);
  hub.setPricing({ global: { type: 'percent', value: 10 } });
  assert.deepEqual(hub.pricingOverview().vendors[0].otherPriceColumns.sort(), ['Cash', 'Dcaret', 'PPC', 'Tot']);
});

test('editing a vendor without mentioning pricing keeps hidden columns; strict number validation; cent rounding', () => {
  const { hub } = customRig([{ Ct: 1, Rate: 1000 }], PM);
  hub.update('v1', { pricing: { mode: 'custom', markup: { type: 'percent', value: 10 }, hide: ['NetCost'] } });
  hub.update('v1', { pricing: { mode: 'global' } });
  assert.deepEqual(hub.get('v1').pricing, { mode: 'global', hide: ['NetCost'] });
  hub.update('v1', { pricing: null });
  assert.deepEqual(hub.get('v1').pricing, { mode: 'global', hide: ['NetCost'] }, 'resetting keeps the hidden columns');
  hub.update('v1', { name: 'Renamed' }); assert.deepEqual(hub.get('v1').pricing.hide, ['NetCost']);
  for (const value of [true, false, [], '  ', '0x10', [5], 0.004 === 1 ? 1 : '1e2']) assert.throws(() => hub.setPricing({ global: { type: 'percent', value } }), /Global markup/, JSON.stringify(value));
  for (const pricing of [5, 'x', true, []]) assert.throws(() => hub.update('v1', { pricing }), /must be an object/);
  assert.deepEqual(hub.previewMarkup({ markup: { type: 'percent', value: 15 }, item: { pricePerCarat: 100.5 } }), { pricePerCarat: 115.58 });
});

// ---------- tiers, minimum margin, rounding ----------
const TIERS = { type: 'tiered', by: 'carat', tiers: [{ upTo: 1, type: 'percent', value: 20 }, { upTo: 3, type: 'percent', value: 12 }, { upTo: null, type: 'perCarat', value: 100 }] };

test('tiered markup picks the tier by carat size (inclusive upper bound) and the last tier for the rest', () => {
  const { hub } = rig();
  const p = (carat, ppc = 1000) => hub.previewMarkup({ markup: TIERS, item: { carat, pricePerCarat: ppc, totalPrice: ppc * carat } });
  assert.equal(p(0.5).pricePerCarat, 1200);
  assert.equal(p(1).pricePerCarat, 1200, '1.00 ct is in the first tier');
  assert.equal(p(1.01).pricePerCarat, 1120);
  assert.equal(p(3).pricePerCarat, 1120);
  assert.equal(p(3.01).pricePerCarat, 1100);
  assert.equal(p(5).totalPrice, 5500, 'per-carat tier adds $100 x 5 ct to the total');
  assert.equal(p(undefined).pricePerCarat, 1100, 'unreadable size falls to the last tier');
});

test('tiered by price uses the vendor cost total', () => {
  const { hub } = rig();
  const m = { type: 'tiered', by: 'price', tiers: [{ upTo: 1000, type: 'percent', value: 30 }, { upTo: null, type: 'percent', value: 10 }] };
  assert.equal(hub.previewMarkup({ markup: m, item: { carat: 0.5, pricePerCarat: 1000, totalPrice: 500 } }).totalPrice, 650);
  assert.equal(hub.previewMarkup({ markup: m, item: { carat: 2, pricePerCarat: 1000, totalPrice: 2000 } }).totalPrice, 2200);
});

test('minimum margin is a floor under any markup; rounding goes up and never undercuts the floor', () => {
  const { hub } = rig();
  const item = { carat: 1, pricePerCarat: 1000, totalPrice: 1000, rapPrice: 2000, discount: -50 };
  assert.equal(hub.previewMarkup({ markup: { type: 'percent', value: 2, floor: 5 }, item }).totalPrice, 1050, 'a 2% markup is lifted to the 5% floor');
  assert.equal(hub.previewMarkup({ markup: { type: 'percent', value: 8, floor: 5 }, item }).totalPrice, 1080, 'a markup above the floor is untouched');
  assert.equal(hub.previewMarkup({ markup: { type: 'none', floor: 5 }, item }).pricePerCarat, 1050, 'a floor alone is enough');
  assert.equal(hub.previewMarkup({ markup: { type: 'percent', value: 10, round: 50 }, item: { carat: 1, pricePerCarat: 1011, totalPrice: 1011 } }).pricePerCarat, 1150, '1112.10 rounds up to the next 50');
  const r = hub.previewMarkup({ markup: { type: 'percent', value: 2, floor: 5, round: 10 }, item });
  assert.equal(r.pricePerCarat, 1050);
  assert.ok(r.pricePerCarat >= 1050);
  assert.equal(r.discount, -47.5, 'discount follows the published price');
  assert.deepEqual(hub.previewMarkup({ markup: { type: 'percent', value: 10, floor: 5 }, item: { carat: 1, pricePerCarat: 0, totalPrice: 0 } }), { carat: 1, pricePerCarat: 0, totalPrice: 0 }, 'no-price placeholders stay');
});

test('markup rules are validated with friendly messages', () => {
  const { hub } = rig();
  const bad = (markup, re) => assert.throws(() => hub.previewMarkup({ markup, item: {} }), re);
  bad({ type: 'tiered', tiers: [] }, /1 to 12 tiers/);
  bad({ type: 'tiered', tiers: [{ upTo: 2, value: 5 }, { upTo: 1, value: 5 }, { upTo: null, value: 1 }] }, /larger than the previous/);
  bad({ type: 'tiered', tiers: [{ upTo: 2, value: 5 }] }, /"up to" must be a number|last tier/);
  bad({ type: 'tiered', tiers: [{ upTo: 2, value: 5 }, { upTo: 9, value: 5 }] }, /last tier covers everything/);
  bad({ type: 'tiered', by: 'color', tiers: [{ upTo: null, value: 5 }] }, /carat" or "price/);
  bad({ type: 'percent', value: 5, floor: -1 }, /minimum margin/);
  bad({ type: 'percent', value: 5, round: 7 }, /round up to/);
  bad({ type: 'sneaky' }, /type must be/);
});

test('tiers, floor and rounding work end to end per vendor and show in the overview', async () => {
  const { hub } = rig();
  hub.update('v1', { pricing: { mode: 'custom', markup: { type: 'tiered', by: 'carat', tiers: [{ upTo: 1.2, type: 'percent', value: 10 }, { upTo: null, type: 'percent', value: 5 }], floor: 6 } } });
  const items = await stock(hub, 'v1');
  assert.equal(items[0].pricePerCarat, 1060, 'A1 (1.5 ct) is in the last tier (5%), lifted to the 6% floor');
  assert.equal(items[0].totalPrice, 1590);
  assert.equal(items[1].pricePerCarat, 0, 'no-price placeholder stays');
  assert.equal(hub.pricingOverview().vendors.find((v) => v.id === 'v1').effective.floor, 6);
});
