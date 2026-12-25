// New / sold / repriced stones: compares each refresh with the one before and keeps a rolling history (30 days) per vendor.
// Only plain facts about a stone are stored (no credentials, no vendor internals); prices are the vendor's own and are marked up when read.
import fs from 'node:fs';
import path from 'node:path';

const KEEP_DAYS = 30;
const MAX_EVENTS = 5000;      // per vendor, newest kept
const MAX_PER_REFRESH = 2000; // a vendor that swaps its whole list must not flood the history
const FIELDS = ['stockId', 'certificateNo', 'lab', 'shape', 'carat', 'color', 'clarity', 'cut', 'polish', 'symmetry', 'fluorescence', 'pricePerCarat', 'totalPrice', 'rapPrice', 'discount'];
const PRICE = ['pricePerCarat', 'totalPrice'];

const norm = (v) => (v === undefined || v === null ? '' : String(v).trim());
/** The identity of a stone across refreshes: certificate (with lab) when there is one, else the vendor's stock id. */
export function stoneKey(it) {
  const cert = norm(it.certificateNo).toUpperCase();
  if (cert) return `c:${norm(it.lab).toUpperCase()}:${cert}`;
  const sid = norm(it.stockId);
  return sid ? `s:${sid}` : null;
}
const summary = (it) => { const o = {}; for (const k of FIELDS) if (it[k] !== undefined && it[k] !== null && it[k] !== '') o[k] = it[k]; return o; };
const price = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const priceChanged = (a, b) => PRICE.some((k) => { const x = price(a[k]), y = price(b[k]); return x !== null && y !== null && Math.abs(x - y) > 0.004; });

/** { added, removed, repriced } between two lists of (mapped) stones. Stones without a usable key are ignored. */
export function diffItems(prev, next) {
  const index = (list) => { const m = new Map(); for (const it of list) { const k = stoneKey(it); if (k && !m.has(k)) m.set(k, it); } return m; };
  const a = index(prev), b = index(next);
  const added = [], removed = [], repriced = [];
  for (const [k, it] of b) { const old = a.get(k); if (!old) added.push(summary(it)); else if (priceChanged(old, it)) repriced.push({ item: summary(it), was: Object.fromEntries(PRICE.filter((p) => price(old[p]) !== null).map((p) => [p, old[p]])) }); }
  for (const [k, it] of a) if (!b.has(k)) removed.push(summary(it));
  return { added, removed, repriced };
}

export function createChangeStore({ dir, now = () => Date.now() }) {
  const memo = new Map();
  const fileOf = (id) => path.join(dir, `${id}.json`);
  const load = (id) => {
    if (memo.has(id)) return memo.get(id);
    let v = { events: [], daily: {} };
    try { const j = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); if (Array.isArray(j.events)) v = { events: j.events, daily: j.daily && typeof j.daily === 'object' ? j.daily : {} }; } catch { /* nothing yet */ }
    memo.set(id, v); return v;
  };
  const save = (id, v) => {
    try { fs.mkdirSync(dir, { recursive: true }); const tmp = `${fileOf(id)}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v)); fs.renameSync(tmp, fileOf(id)); } catch { /* history is a convenience: never break a refresh */ }
  };
  return {
    /** Record what changed between two refreshes of one vendor. */
    record(id, { added, removed, repriced }, currency = 'USD') {
      const at = new Date(now()).toISOString(), day = at.slice(0, 10), v = load(id);
      const room = MAX_PER_REFRESH;
      const c = currency && currency !== 'USD' ? { c: currency } : {}; // the currency the prices were in when recorded (absent = US dollars)
      const ev = [
        ...added.slice(0, room).map((item) => ({ at, type: 'added', item, ...c })),
        ...removed.slice(0, room).map((item) => ({ at, type: 'removed', item, ...c })),
        ...repriced.slice(0, room).map((r) => ({ at, type: 'repriced', item: r.item, was: r.was, ...c })),
      ];
      const d = (v.daily[day] ??= { added: 0, removed: 0, repriced: 0 });
      d.added += added.length; d.removed += removed.length; d.repriced += repriced.length;
      const cutoff = now() - KEEP_DAYS * 86_400_000;
      v.events = [...ev, ...v.events].filter((e) => Date.parse(e.at) >= cutoff).slice(0, MAX_EVENTS);
      for (const k of Object.keys(v.daily)) if (Date.parse(k) < cutoff - 86_400_000) delete v.daily[k];
      save(id, v);
      return { added: added.length, removed: removed.length, repriced: repriced.length };
    },
    events(id) { return load(id).events; },
    daily(id) { return load(id).daily; },
  };
}
