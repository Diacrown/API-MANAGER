// Currency conversion. The hub does its sums in US dollars (a markup of "$5 per carat" is dollars). A vendor can quote in another currency (converted to dollars
// before the markup is added), and the website can ask for the finished price in another currency (?currency=INR).
//
// Rates are "units of that currency for 1 US dollar" (1 USD = 83.5 INR -> 83.5). Two sources:
//   - rates you type in (manual): used until you change them, never expire, and always win over automatic ones;
//   - automatic: fetched every few hours from the European Central Bank's reference rates (via frankfurter.dev). A fixed address, nothing the console can change.
// A rate that is missing or too old is NOT guessed: whatever needs it is paused (the website gets a clear "not ready" answer) instead of publishing a wrong price.
import fs from 'node:fs';
import path from 'node:path';

export const BASE = 'USD';
export const COMMON = ['USD', 'EUR', 'GBP', 'INR', 'AED', 'AUD', 'CAD', 'CHF', 'CNY', 'HKD', 'ILS', 'JPY', 'SGD', 'THB', 'ZAR'];
export const PROVIDER = { name: 'European Central Bank reference rates (frankfurter.dev)', url: 'https://api.frankfurter.dev/v1/latest?base=USD' };
const CODE = /^[A-Z]{3}$/;
const ZERO_DECIMALS = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'PYG']);
const AUTO_EVERY_MS = 6 * 3_600_000;       // how often the automatic rates are refreshed
const RETRY_MS = 20 * 60_000;              // after a failed attempt
const STALE_MS = 5 * 86_400_000;           // the ECB publishes on working days only; a long weekend plus a holiday still passes
const BIG_CHANGE = 0.3;                    // a rate that moves more than 30% at once is treated as a typo or a bad feed, not a market move
const MAX_RESPONSE = 200_000;
const MAX_CODES = 80;
const SKEW_MS = 3_600_000;                 // a clock may be an hour off; further in the future than that is treated as untrustworthy
const MIN_REFRESH_GAP_MS = 60_000;         // the console button cannot hammer the rate service
const okRate = (n) => Number.isFinite(n) && n >= 1e-6 && n <= 1e7;
const okTime = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

export const decimalsOf = (code) => (ZERO_DECIMALS.has(code) ? 0 : 2);
export const roundFor = (x, code) => { const d = decimalsOf(code), f = 10 ** d; return Math.round(Number((x * f).toPrecision(14))) / f; };
export class FxError extends Error { constructor(message, code = 'invalid', status = 400) { super(message); this.name = 'FxError'; this.code = code; this.status = status; } }
const bad = (m) => { throw new FxError(m); };
const rateNumber = (v, label) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > 1e7 || n < 1e-6) bad(`${label}: the rate must be a number above 0 (how many of that currency one US dollar buys, e.g. 83.5)`);
  return Number(n.toPrecision(10));
};

export function createFx({ file, now = () => Date.now(), fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  let st = { manual: {}, auto: { rates: {}, times: {}, at: null, date: null }, autoEnabled: false, lastTry: null, lastError: '', failures: 0 };
  const read = () => {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const manual = {};
      for (const [c, v] of Object.entries(j.manual ?? {})) if (CODE.test(c) && c !== BASE && okRate(Number(v?.rate))) manual[c] = { rate: Number(v.rate), at: okTime(v.at) ?? '' };
      const rates = {}, times = {};
      const at = okTime(j.auto?.at);
      for (const [c, v] of Object.entries(j.auto?.rates ?? {})) if (CODE.test(c) && c !== BASE && okRate(Number(v))) { rates[c] = Number(v); times[c] = okTime(j.auto?.times?.[c]) ?? at; }
      st = { manual, auto: { rates, times, at, date: typeof j.auto?.date === 'string' ? j.auto.date.slice(0, 10) : null }, autoEnabled: j.autoEnabled === true, lastTry: okTime(j.lastTry), lastError: String(j.lastError ?? '').slice(0, 400), failures: Number(j.failures) || 0 };
    } catch { /* first run, or an unreadable file: start with no rates (nothing converts until one is added) */ }
  };
  read();
  const save = () => {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(st, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); return true; }
    catch { return false; }
  };
  const iso = (t) => new Date(t).toISOString();
  const freshAt = (t) => { if (!t) return false; const age = now() - Date.parse(t); return age >= -SKEW_MS && age <= STALE_MS; }; // not older than 5 days, and not from the future
  const autoFresh = (code) => freshAt(st.auto.times[code] ?? st.auto.at);

  /** { rate, source, at } for a currency, or null when there is no usable rate (missing, or an automatic one that has gone stale). */
  function rateOf(code) {
    if (code === BASE) return { rate: 1, source: 'base', at: null };
    const m = st.manual[code];
    if (m) return { rate: m.rate, source: 'manual', at: m.at };
    if (st.auto.rates[code] && autoFresh(code)) return { rate: st.auto.rates[code], source: 'auto', at: st.auto.times[code] ?? st.auto.at };
    return null;
  }
  /** A short text that changes whenever the rate a currency would use changes. For caches. */
  const keyOf = (code) => { const r = rateOf(code); return r ? String(r.rate) : 'x'; };
  const why = (code) => (st.auto.rates[code] && !st.manual[code] && !autoFresh(code) ? `the automatic ${code} rate is more than ${STALE_MS / 86_400_000} days old` : `there is no ${code} rate yet`);

  function list() {
    const codes = new Set([...Object.keys(st.manual), ...Object.keys(st.auto.rates)]);
    return [...codes].sort().map((code) => {
      const m = st.manual[code], a = st.auto.rates[code];
      const use = rateOf(code);
      return { code, rate: use?.rate ?? null, source: use?.source ?? 'stale', at: use?.at ?? (m?.at || st.auto.times[code] || st.auto.at), manual: m?.rate ?? null, auto: a ?? null, usable: Boolean(use), decimals: decimalsOf(code) };
    });
  }
  /** Currencies that are priced from an automatic rate right now (no typed rate overrides them). */
  const autoUsed = () => Object.keys(st.auto.rates).filter((c) => !st.manual[c]);
  const dueAt = () => { const t = st.lastTry ? Date.parse(st.lastTry) : NaN; return Number.isFinite(t) && t <= now() + SKEW_MS ? t + (st.failures ? RETRY_MS : AUTO_EVERY_MS) : 0; };
  const status = () => ({
    base: BASE, common: COMMON, rates: list(),
    auto: { enabled: st.autoEnabled, provider: PROVIDER.name, updatedAt: st.auto.at, rateDate: st.auto.date, fresh: freshAt(st.auto.at), anyStale: autoUsed().some((c) => !autoFresh(c)), staleAfterDays: STALE_MS / 86_400_000, lastTry: st.lastTry, error: st.lastError || null, nextTry: st.autoEnabled ? iso(dueAt()) : null },
  });

  /** Changes the manual rates (a number sets one, null/'' removes it) and/or switches automatic updates on or off. */
  function set(body = {}, { force = false } = {}) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) bad('Send an object');
    const next = { ...st.manual }, notes = [], big = [];
    if (body.manual !== undefined) {
      if (body.manual === null || typeof body.manual !== 'object' || Array.isArray(body.manual)) bad('"manual" must be an object like {"INR": 83.5}');
      const entries = Object.entries(body.manual);
      if (entries.length > 40) bad('Too many rates in one go');
      for (const [raw, v] of entries) {
        const code = String(raw).trim().toUpperCase();
        if (!CODE.test(code)) bad(`"${raw}" is not a currency code (three letters, e.g. INR)`);
        if (code === BASE) bad('US dollars are the base currency (always 1), so they have no rate to set');
        if (v === null || v === '') { if (next[code]) notes.push(`${code} own rate removed`); delete next[code]; continue; }
        const rate = rateNumber(v, code);
        const prev = rateOf(code)?.rate;
        if (prev && Math.abs(rate / prev - 1) > BIG_CHANGE) big.push(`${code}: ${rate} instead of ${prev}`);
        notes.push(`${code} ${prev ? `${prev} -> ` : ''}${rate}`);
        next[code] = { rate, at: iso(now()) };
      }
      if (big.length && !force) throw new FxError(`These rates are very different from the current ones: ${big.join('; ')}. If they are right, confirm them (this is checked in case of a typo).`, 'confirm_needed', 409);
    }
    if (body.auto !== undefined && typeof body.auto?.enabled !== 'boolean') bad('"auto.enabled" must be true or false');
    const before = { manual: st.manual, autoEnabled: st.autoEnabled };
    st.manual = next;
    if (body.auto !== undefined) { if (body.auto.enabled !== st.autoEnabled) notes.push(`automatic updates ${body.auto.enabled ? 'on' : 'off'}`); st.autoEnabled = body.auto.enabled; }
    if (!save()) { st.manual = before.manual; st.autoEnabled = before.autoEnabled; throw new FxError('The rates could not be saved (the data folder is not writable), so nothing was changed.', 'save_failed', 500); }
    log({ kind: 'admin', detail: `currency rates changed: ${notes.join(', ') || 'no change'}` });
    return status();
  }

  let inflight = null;
  /** Fetches the automatic rates now. Rates that move more than 30% at once are not accepted (they are kept as they were and reported). */
  async function readCapped(res) { // stop reading as soon as the answer is bigger than any real one
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_RESPONSE) throw new Error('the rate service sent an unexpectedly large answer');
    if (!res.body?.getReader) { const text = await res.text(); if (text.length > MAX_RESPONSE) throw new Error('the rate service sent an unexpectedly large answer'); return text; }
    const reader = res.body.getReader(), chunks = []; let size = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > MAX_RESPONSE) { try { await reader.cancel(); } catch { /* closing anyway */ } throw new Error('the rate service sent an unexpectedly large answer'); } chunks.push(value); }
    return Buffer.concat(chunks).toString('utf8');
  }
  /** `throttle`: the console button asks at most once a minute (the background refresh is already spaced out). */
  function refresh({ throttle = false } = {}) {
    if (inflight) return inflight;
    if (throttle && st.lastTry && Math.abs(now() - Date.parse(st.lastTry)) < MIN_REFRESH_GAP_MS) return Promise.reject(new FxError('The rates were just checked. Wait a minute before asking again.', 'too_soon', 429));
    inflight = (async () => {
      await null; // lets `inflight` be assigned before anything can throw, so a failure can never leave it stuck
      st.lastTry = iso(now());
      try {
        const res = await fetchImpl(PROVIDER.url, { redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`the rate service answered HTTP ${res.status}`);
        const text = await readCapped(res);
        let j; try { j = JSON.parse(text); } catch { throw new Error('the rate service did not send JSON'); }
        if (j?.base !== BASE || !j.rates || typeof j.rates !== 'object' || Array.isArray(j.rates)) throw new Error('the rate service answer is not in the expected form');
        const rates = {}, times = {}, skipped = [], stamp = iso(now());
        for (const [code, v] of Object.entries(j.rates).slice(0, MAX_CODES)) {
          if (!CODE.test(code) || code === BASE) continue;
          const n = Number(v);
          if (!okRate(n)) { skipped.push(code); continue; }
          const old = st.auto.rates[code];
          if (old && Math.abs(n / old - 1) > BIG_CHANGE) { skipped.push(code); rates[code] = old; times[code] = st.auto.times[code] ?? st.auto.at; continue; } // keep the previous rate AND its age: a rate the service keeps disagreeing with goes stale and pauses, it is never made to look fresh
          rates[code] = Number(n.toPrecision(10)); times[code] = stamp;
        }
        if (!Object.keys(rates).length) throw new Error('the rate service sent no usable rates');
        const date = typeof j.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.date) ? j.date : null;
        st.auto = { rates, times, at: stamp, date };
        st.lastError = skipped.length ? `${skipped.length} rate(s) moved more than ${BIG_CHANGE * 100}% at once and were not accepted: ${skipped.slice(0, 8).join(', ')}` : '';
        st.failures = 0;
        save();
        log({ kind: 'fx', ok: true, detail: `${Object.keys(rates).length} currency rates updated${skipped.length ? `, ${skipped.length} held back` : ''}` });
        return status();
      } catch (e) {
        st.lastError = `Could not update the rates: ${String(e.message ?? e).slice(0, 200)}`;
        st.failures += 1;
        save();
        log({ kind: 'fx', ok: false, detail: st.lastError });
        throw new FxError(st.lastError, 'rates_unavailable', 502);
      } finally { inflight = null; }
    })();
    return inflight;
  }

  let wasStale = false;
  /** Called by the monitor every half minute: refreshes the automatic rates when due, and raises an alert when they go stale (and when they recover). */
  async function tick(notify = async () => {}) {
    try {
      if (st.autoEnabled) {
        const due = now() >= dueAt();
        if (due) { try { await refresh(); } catch { /* recorded in lastError */ } }
      }
      const stale = autoUsed().some((c) => !autoFresh(c)); // true even when automatic updates were switched off: old automatic rates still price stock until they expire
      if (stale && !wasStale) await notify({ level: 'warn', title: 'Currency rates are out of date', message: `${st.lastError || 'The automatic rates could not be refreshed.'} Prices in other currencies are paused until rates are updated. Update them on the Pricing page, or type the rates in by hand.` });
      if (!stale && wasStale) await notify({ level: 'ok', title: 'Currency rates are updated again', message: 'Prices in other currencies are served again.' });
      wasStale = stale;
    } catch { /* never crash the hub */ }
  }

  return { rateOf, keyOf, why, list, status, set, refresh, tick, base: BASE };
}
