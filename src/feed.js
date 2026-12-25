// The combined feed: every live vendor's stock merged into ONE clean list under neutral source names.
//  - values are normalised (Round / Excellent / Faint ...) so one filter works for every vendor
//  - the same certificate offered by several vendors is listed once (the lowest price)
//  - only standard fields are published, so vendor-specific columns never leak out
//  - filters, sorting and paging, so a website needs a single call
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CANONICAL_FIELDS } from './mapping.js';
import { roundFor } from './fx.js';
import { num as priceNum, priceKind } from './money.js';

// ---------- value normalisation ----------
const k = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const title = (s) => String(s).trim().toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const table = (pairs) => { const m = new Map(); for (const [canon, words] of Object.entries(pairs)) for (const w of words.split(' ')) m.set(k(w), canon); return m; };
const SHAPES = table({
  Round: 'rd rnd round br brilliant roundbrilliant rbc roundbrilliantcut',
  Princess: 'pr prn prin princess princesscut',
  Cushion: 'cu cus cush cushion cushionmodified cmb cushionbrilliant cushionmodifiedbrilliant',
  Emerald: 'em emer emerald ec emeraldcut',
  Oval: 'ov oval ovl',
  Pear: 'ps pe pear pearshape pearshaped',
  Marquise: 'mq mar marq marquise mqe',
  Radiant: 'rad ra radiant radiantcut',
  Heart: 'hs ht hrt heart',
  Asscher: 'as ash asscher squareemerald sqem',
  Trilliant: 'tr tri trilliant triangle',
  Baguette: 'bg bag baguette',
});
const GRADES = table({ Ideal: 'id ideal', Excellent: 'ex exc excellent x', 'Very Good': 'vg verygood vgd', Good: 'g gd good', Fair: 'f fr fair', Poor: 'p pr poor' });
const FLUOR = table({ None: 'non none n nil no neg negligible', Faint: 'fnt f faint fa', Medium: 'med m medium md', Strong: 'stg s strong st str', 'Very Strong': 'vst vs verystrong vstg vstr' });
const CLARITIES = ['FL', 'IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2', 'SI3', 'I1', 'I2', 'I3'];
const CLARITY_WORDS = new Map([['flawless', 'FL'], ['internallyflawless', 'IF']]);
const COLORS = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const EMPTY = /^(|-|--|n\/?a|na|null|nil|undefined|unknown|\.|0)$/i;

const empty = (v) => v === undefined || v === null || (typeof v === 'string' && EMPTY.test(v.trim()));
export const normShape = (v) => { const s = String(v).trim(); return SHAPES.get(k(s)) ?? title(s); };
export const normGrade = (v) => { const s = String(v).trim(); return GRADES.get(k(s)) ?? title(s); };
export const normClarity = (v) => { const s = String(v).trim(); const key = k(s); return CLARITY_WORDS.get(key) ?? key.toUpperCase().replace(/^(VVS|VS|SI)(\d)$/, '$1$2'); };
export const normColor = (v) => { const s = String(v).trim(); return /^[a-z]{1,2}(\s*[-/]\s*[a-z]{1,2})?$/i.test(s) ? s.toUpperCase().replace(/\s+/g, '') : title(s); };
export const normFluor = (v) => {
  const s = String(v).trim(), whole = FLUOR.get(k(s));
  if (whole) return whole;
  const t = s.split(/\s+/);
  for (const n of [2, 1]) { const head = FLUOR.get(k(t.slice(0, n).join(' '))); if (head && t.length > n) return `${head} ${title(t.slice(n).join(' '))}`; }
  return title(s);
};
const normLab = (v) => String(v).trim().toUpperCase();
const httpUrl = (v) => { try { const u = new URL(String(v).trim()); return /^https?:$/.test(u.protocol) ? u.href : undefined; } catch { return undefined; } };
const FIELD_NORM = { shape: normShape, color: normColor, clarity: normClarity, cut: normGrade, polish: normGrade, symmetry: normGrade, fluorescence: normFluor, lab: normLab,
  imageUrl: httpUrl, videoUrl: httpUrl, certificateUrl: httpUrl };
export const FEED_FIELDS = CANONICAL_FIELDS.filter((f) => f !== 'comments'); // vendor remarks can name the vendor: never published here
const NUMERIC = new Set(['carat', 'pricePerCarat', 'totalPrice', 'rapPrice', 'discount', 'length', 'width', 'depth', 'depthPct', 'tablePct', 'ratio', 'crownAngle', 'crownHeight', 'pavilionAngle', 'pavilionDepth']);
const r2 = (x) => Math.round(Number((x * 100).toPrecision(12))) / 100;

/** One vendor row -> one clean stone (standard fields only, normalised values, missing price filled from the other one). */
export function cleanItem(raw) {
  const o = {};
  for (const f of FEED_FIELDS) {
    let v = raw[f];
    if (empty(v)) continue;
    if (NUMERIC.has(f)) { if (typeof v !== 'number' || !Number.isFinite(v)) continue; }
    else if (typeof v === 'object') continue;
    else v = FIELD_NORM[f] ? FIELD_NORM[f](v) : String(v).trim();
    if (v === undefined || v === '') continue;
    o[f] = v;
  }
  if (o.carat > 0) {
    if (!(o.totalPrice > 0) && o.pricePerCarat > 0) o.totalPrice = r2(o.pricePerCarat * o.carat);
    else if (!(o.pricePerCarat > 0) && o.totalPrice > 0) o.pricePerCarat = r2(o.totalPrice / o.carat);
  }
  return o;
}
const hasPrice = (o) => o.totalPrice > 0 || o.pricePerCarat > 0;
const certKey = (o) => (o.certificateNo ? `${o.lab ?? ''}|${String(o.certificateNo).toUpperCase().replace(/\s+/g, '')}` : null);
const priceOf = (o) => (o.totalPrice > 0 ? o.totalPrice : o.pricePerCarat > 0 ? o.pricePerCarat * (o.carat || 1) : Infinity);

// ---------- ranges and filters ----------
const range = (list, a, b) => { const i = list.indexOf(a), j = list.indexOf(b); return i < 0 || j < 0 ? null : list.slice(Math.min(i, j), Math.max(i, j) + 1); };
/** "D-F,H" -> ["D","E","F","H"] (colour); "IF-VS2" -> clarity grades; anything else is a plain list. Returns null when a range cannot be read. */
function expand(text, norm, ordered) {
  const out = new Set();
  for (const part of String(text).split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = ordered && part.match(/^([A-Za-z0-9]+)\s*-\s*([A-Za-z0-9]+)$/);
    if (m) { const r = range(ordered, norm(m[1]), norm(m[2])); if (!r) return null; r.forEach((x) => out.add(x)); } else out.add(norm(part));
  }
  return out;
}
export class QueryError extends Error { constructor(message) { super(message); this.name = 'QueryError'; } }
const SORTS = { price: ['totalPrice', 1], '-price': ['totalPrice', -1], carat: ['carat', 1], '-carat': ['carat', -1], ppc: ['pricePerCarat', 1], '-ppc': ['pricePerCarat', -1] };

/** Turns ?query parameters into a predicate. Anything unreadable is an error the caller can show (never silently ignored). */
export function parseQuery(sp) {
  const num = (name) => { const v = sp.get(name); if (v === null || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new QueryError(`"${name}" must be a number`); return n; };
  const list = (name, norm, ordered) => { const v = sp.get(name); if (!v) return null; const s = expand(v, norm, ordered); if (!s) throw new QueryError(`"${name}" has a range that is not valid, e.g. ${name === 'color' ? 'D-F' : 'IF-VS2'}`); return s; };
  const f = {
    shape: list('shape', normShape), color: list('color', (x) => normColor(x), COLORS), clarity: list('clarity', normClarity, CLARITIES), cut: list('cut', normGrade), polish: list('polish', normGrade),
    symmetry: list('symmetry', normGrade), fluorescence: list('fluorescence', normFluor), lab: list('lab', normLab), source: list('source', (x) => String(x).trim().toLowerCase()),
    caratMin: num('carat_min'), caratMax: num('carat_max'), priceMin: num('price_min'), priceMax: num('price_max'), ppcMin: num('ppc_min'), ppcMax: num('ppc_max'),
    image: sp.get('has_image') === '1', video: sp.get('has_video') === '1', cert: sp.get('has_certificate') === '1',
    q: (sp.get('q') ?? '').trim().toUpperCase().replace(/\s+/g, ''),
    rate: 1, cur: 'USD', // set by the caller when the website asked for another currency: price filters then mean that currency
  };
  const sortKey = sp.get('sort') ?? 'price';
  if (!SORTS[sortKey]) throw new QueryError(`"sort" must be one of: ${Object.keys(SORTS).join(', ')}`);
  const lim = sp.get('limit'), off = sp.get('offset');
  if ((lim !== null && !/^\d+$/.test(lim)) || (off !== null && !/^\d+$/.test(off))) throw new QueryError('"limit" and "offset" must be whole numbers');
  return { f, sort: sortKey, limit: Math.min(Math.max(Number(lim ?? 100) || 100, 1), 1000), offset: Math.min(Number(off ?? 0), 10_000_000) };
}
const PRICE_FIELDS = ['pricePerCarat', 'totalPrice', 'rapPrice'];
/** A price as the website will see it in the requested currency (what a price filter is compared with). */
const shown = (x, f) => (f.rate === 1 || typeof x !== 'number' ? x : roundFor(x * f.rate, f.cur));
/** One stone, or a "was" record, with its prices in the requested currency. */
export function convertPrices(o, cur) {
  if (!cur || cur.rate === 1) return o;
  const out = { ...o };
  for (const k of PRICE_FIELDS) {
    if (!(k in out)) continue;
    const kind = priceKind(out[k]); // a price written as text ("$1,200.00") is read the same way the markup reads it; one we cannot read is dropped, never shown in the wrong currency
    if (kind === 'ok') out[k] = roundFor(priceNum(out[k]) * cur.rate, cur.code); else if (kind === 'bad') delete out[k];
  }
  return out;
}
const matches = (it, f) => {
  if (f.shape && !f.shape.has(it.shape)) return false;
  if (f.color && !f.color.has(it.color)) return false;
  if (f.clarity && !f.clarity.has(it.clarity)) return false;
  if (f.cut && !f.cut.has(it.cut)) return false;
  if (f.polish && !f.polish.has(it.polish)) return false;
  if (f.symmetry && !f.symmetry.has(it.symmetry)) return false;
  if (f.fluorescence && !f.fluorescence.has(it.fluorescence)) return false;
  if (f.lab && !f.lab.has(it.lab)) return false;
  if (f.source && !f.source.has(it.source)) return false;
  if (f.caratMin !== null && !(it.carat >= f.caratMin)) return false;
  if (f.caratMax !== null && !(it.carat <= f.caratMax)) return false;
  if (f.priceMin !== null && !(shown(it.totalPrice, f) >= f.priceMin)) return false;
  if (f.priceMax !== null && !(shown(it.totalPrice, f) <= f.priceMax)) return false;
  if (f.ppcMin !== null && !(shown(it.pricePerCarat, f) >= f.ppcMin)) return false;
  if (f.ppcMax !== null && !(shown(it.pricePerCarat, f) <= f.ppcMax)) return false;
  if (f.image && !it.imageUrl) return false;
  if (f.video && !it.videoUrl) return false;
  if (f.cert && !it.certificateNo) return false;
  if (f.q && !(String(it.certificateNo ?? '').toUpperCase().replace(/\s+/g, '') === f.q || String(it.id).toUpperCase() === f.q || String(it.stockId ?? '').toUpperCase() === f.q)) return false;
  return true;
};

// ---------- settings + neutral names ----------
const DEFAULT_SETTINGS = { dedupe: true, requirePrice: true, requireImage: false, requireCertificate: false, mediaProxy: 'images' }; // mediaProxy: off | images | all (see media.js)
const MEDIA_MODES = ['off', 'images', 'all'];
const ALIAS_RE = /^[a-z0-9]{2,12}$/;
const newAlias = (taken) => { for (;;) { const a = crypto.randomBytes(4).toString('hex').slice(0, 6).replace(/^\d/, (d) => 'abcdefghij'[Number(d)]); if (!taken.has(a)) return a; } };

export function createFeed({ hub, file }) {
  let st = { aliases: Object.create(null), settings: { ...DEFAULT_SETTINGS } };
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); st = { aliases: Object.assign(Object.create(null), j.aliases && typeof j.aliases === 'object' ? j.aliases : {}), settings: { ...DEFAULT_SETTINGS, ...(j.settings ?? {}) } }; } catch { /* first run */ }
  const save = () => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(st, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); } catch { /* keep running with in-memory settings */ } };
  const aliasOf = (id) => {
    if (!st.aliases[id]) { st.aliases[id] = newAlias(new Set(Object.values(st.aliases))); save(); }
    return st.aliases[id];
  };

  let mediaIdx = null; // { sig, map } id -> links
  const caches = new Map(); // a few merged views (one per key scope), so a scoped key and the media route do not evict each other
  function merged(scope) {
    const { peeks, skipped } = hub.feedSources(scope);
    const sig = JSON.stringify([peeks.map((p) => [p.id, p.key, aliasOf(p.id)]), st.settings]);
    const hitCache = caches.get(sig);
    if (hitCache) { caches.delete(sig); caches.set(sig, hitCache); return { ...hitCache, peeks, skipped }; } // most recently used goes last
    const dropped = { noPrice: 0, noImage: 0, noCertificate: 0, duplicates: 0 };
    const sources = peeks.map((p) => ({ source: aliasOf(p.id), count: 0, updatedAt: p.fetchedAt }));
    let items = [];
    peeks.forEach((p, idx) => {
      const alias = sources[idx].source;
      for (const raw of p.items) {
        const it = cleanItem(raw);
        if (!Object.keys(it).length) continue;
        if (st.settings.requirePrice && !hasPrice(it)) { dropped.noPrice++; continue; }
        if (st.settings.requireImage && !it.imageUrl) { dropped.noImage++; continue; }
        if (st.settings.requireCertificate && !it.certificateNo) { dropped.noCertificate++; continue; }
        const sid = String(raw.stockId ?? it.certificateNo ?? '').trim();
        items.push({ id: `${alias}-${sid || items.length}`, source: alias, ...it });
      }
    });
    if (st.settings.dedupe) {
      const best = new Map();
      for (const it of items) { const key = certKey(it); if (!key) continue; const cur = best.get(key); if (!cur || priceOf(it) < priceOf(cur)) best.set(key, it); }
      const keep = [];
      for (const it of items) { const key = certKey(it); if (key && best.get(key) !== it) { dropped.duplicates++; continue; } keep.push(it); }
      items = keep;
    }
    const seen = new Set(); // the same id twice (a vendor repeating a stock number) is published once
    items = items.filter((it) => (seen.has(it.id) ? false : seen.add(it.id)));
    const bySource = new Map(); for (const it of items) bySource.set(it.source, (bySource.get(it.source) ?? 0) + 1);
    for (const s of sources) s.count = bySource.get(s.source) ?? 0;
    const built = { sig, items, sources, dropped, sorted: new Map(), index: { byId: null } };
    if (caches.size >= 4) caches.delete(caches.keys().next().value);
    caches.set(sig, built);
    return { ...built, peeks, skipped };
  }
  const sortedBy = (c, key) => {
    let arr = c.sorted.get(key);
    if (!arr) {
      const [field, dir] = SORTS[key];
      arr = [...c.items].sort((a, b) => { const x = a[field], y = b[field]; if (x === undefined && y === undefined) return a.id < b.id ? -1 : 1; if (x === undefined) return 1; if (y === undefined) return -1; return (x - y) * dir || (a.id < b.id ? -1 : 1); });
      c.sorted.set(key, arr);
    }
    return arr;
  };

  /** The currency a request asks for (?currency=INR): { code, rate, updatedAt }. Dollars when not asked; a currency with no usable rate is an error that lists what is available. */
  function currencyFor(sp) {
    const raw = sp.get('currency');
    if (raw === null || raw.trim() === '') return { code: 'USD', rate: 1, updatedAt: null };
    const code = raw.trim().toUpperCase();
    const r = /^[A-Z]{3}$/.test(code) ? hub.fx.rateOf(code) : null;
    if (!r) throw new QueryError(`"currency" must be one of: ${['USD', ...hub.fx.list().filter((x) => x.usable).map((x) => x.code)].join(', ')}`);
    return { code, rate: r.rate, updatedAt: r.at };
  }
  const curInfo = (cur) => (cur.code === 'USD' ? { currency: 'USD' } : { currency: cur.code, rate: cur.rate, ratesUpdatedAt: cur.updatedAt });

  return {
    aliasOf, currencyFor, curInfo, convertPrices,
    mediaMode: () => (MEDIA_MODES.includes(st.settings.mediaProxy) ? st.settings.mediaProxy : 'images'),
    /** The picture / video / certificate links of a stone by its public id, for the media proxy. Built from every live vendor's own list (not from a filtered view), so a link a scoped key was given still resolves when another vendor offers the same certificate cheaper. */
    findItem(id) {
      const { peeks } = hub.feedSources(['*']);
      const sig = JSON.stringify(peeks.map((p) => [p.id, p.key, aliasOf(p.id)]));
      if (mediaIdx?.sig !== sig) {
        const map = new Map();
        for (const p of peeks) {
          const alias = aliasOf(p.id);
          for (const raw of p.items) {
            const it = cleanItem(raw);
            const sid = String(raw.stockId ?? it.certificateNo ?? '').trim();
            if (!sid || !(it.imageUrl || it.videoUrl || it.certificateUrl)) continue;
            const key = `${alias}-${sid}`;
            if (!map.has(key)) map.set(key, { imageUrl: it.imageUrl, videoUrl: it.videoUrl, certificateUrl: it.certificateUrl });
          }
        }
        mediaIdx = { sig, map };
      }
      return mediaIdx.map.get(id);
    },
    /** What the public API returns for GET /api/stock. */
    query(scope, sp) {
      const cur = currencyFor(sp);
      const q = parseQuery(sp);
      q.f.rate = cur.rate; q.f.cur = cur.code;
      const c = merged(scope);
      const all = sortedBy(c, q.sort);
      const hit = []; let n = 0;
      for (const it of all) if (matches(it, q.f)) { if (n >= q.offset && hit.length < q.limit) hit.push(it); n++; }
      const times = c.peeks.map((p) => p.fetchedAt).sort();
      return { updatedAt: times[times.length - 1] ?? null, oldestSource: times[0] ?? null, ...curInfo(cur), total: c.items.length, matches: n, limit: q.limit, offset: q.offset, sources: c.sources.map((s) => ({ ...s })), items: hit.map((it) => convertPrices(it, cur)) };
    },
    /** What the public API returns for GET /api/changes: new, gone and repriced stones (marked-up prices), newest first. */
    changes(scope, sp) {
      const cur = currencyFor(sp);
      const sinceRaw = sp.get('since');
      const since = sinceRaw ? Date.parse(sinceRaw) : Date.now() - 7 * 86_400_000;
      if (!Number.isFinite(since)) throw new QueryError('"since" must be a date such as 2030-01-31 or 2030-01-31T08:00:00Z');
      const type = sp.get('type');
      if (type && !['added', 'removed', 'repriced'].includes(type)) throw new QueryError('"type" must be added, removed or repriced');
      const lim = sp.get('limit'), off = sp.get('offset');
      if ((lim !== null && !/^\d+$/.test(lim)) || (off !== null && !/^\d+$/.test(off))) throw new QueryError('"limit" and "offset" must be whole numbers');
      const limit = Math.min(Math.max(Number(lim ?? 100) || 100, 1), 1000), offset = Math.min(Number(off ?? 0), 10_000_000);
      let events = [];
      const daily = {};
      for (const { id, events: evs, daily: days } of hub.changesFor(scope)) {
        const alias = aliasOf(id);
        for (const e of evs) {
          if (Date.parse(e.at) < since || (type && e.type !== type)) continue;
          const item = cleanItem(e.item), sid = String(e.item.stockId ?? e.item.certificateNo ?? '').trim();
          events.push({ at: e.at, type: e.type, source: alias, item: convertPrices({ id: `${alias}-${sid}`, source: alias, ...item }, cur), ...(e.was ? { was: convertPrices(e.was, cur) } : {}) });
        }
        for (const [day, d] of Object.entries(days)) { const a = (daily[day] ??= { date: day, added: 0, removed: 0, repriced: 0 }); a.added += d.added; a.removed += d.removed; a.repriced += d.repriced; }
      }
      events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
      return { since: new Date(since).toISOString(), ...curInfo(cur), total: events.length, limit, offset, daily: Object.values(daily).sort((a, b) => (a.date < b.date ? 1 : -1)), events: events.slice(offset, offset + limit) };
    },
    /** Console view: names, counts and what the clean-up removed. */
    overview() {
      const c = merged(['*']);
      const vendors = hub.list().map((v) => ({ id: v.id, name: v.name, status: v.status, alias: aliasOf(v.id), inFeed: c.peeks.some((p) => p.id === v.id), items: c.sources.find((s) => s.source === st.aliases[v.id])?.count ?? 0 }));
      return { settings: { ...st.settings }, vendors, total: c.items.length, dropped: { ...c.dropped }, skipped: c.skipped };
    },
    setSettings(b = {}) {
      const next = { ...st.settings };
      if (b.mediaProxy !== undefined) { if (!MEDIA_MODES.includes(b.mediaProxy)) throw new Error('"mediaProxy" must be off, images or all'); next.mediaProxy = b.mediaProxy; }
      for (const key of Object.keys(DEFAULT_SETTINGS).filter((k) => k !== 'mediaProxy')) if (b[key] !== undefined) { if (typeof b[key] !== 'boolean') throw new Error(`"${key}" must be true or false`); next[key] = b[key]; }
      st.settings = next; save(); return { ...next };
    },
    setAlias(id, alias) {
      hub.get(id);
      const a = String(alias ?? '').trim().toLowerCase();
      if (!ALIAS_RE.test(a)) throw new Error('A public name is 2-12 lowercase letters or digits');
      if (Object.entries(st.aliases).some(([other, x]) => other !== id && x === a)) throw new Error('That public name is already used by another vendor');
      if (hub.list().some((v) => v.id !== id && v.id === a)) throw new Error('Do not use another vendor\'s real id as a public name');
      st.aliases[id] = a; save(); return a;
    },
    reshuffleAlias(id) { hub.get(id); delete st.aliases[id]; return aliasOf(id); },
  };
}
