// Reading a price a vendor wrote as text. One reader for the hub (markup, conversion) and the public feed, so they can never disagree.

/** A number from "1200", "1,200.50" (US), "1.200,50" (European), "1200,50", "$1,200", "USD 1200" ... or null when it is not a readable number. */
export function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || v.trim() === '') return null;
  let s = v.trim().replace(/\b(usd|eur|gbp|inr|aud|cad|hkd|aed|chf|jpy)\b/gi, '').replace(/[$€£¥₹\s]/g, '');
  const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) { // both marks: the one that comes last is the decimal point, the other groups thousands
    s = comma > dot ? s.replace(/\./g, '').replace(/,(?=[^,]*$)/, '.').replace(/,/g, '') : s.replace(/,/g, '');
  } else if (comma >= 0) s = /^\d+,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, ''); // "1200,50" is a decimal comma; "1,200" a thousands comma
  else if (/^\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, ''); // "1.200.000" can only be thousands
  const n = Number(s);
  return s !== '' && Number.isFinite(n) ? n : null;
}
/** 'ok' = a usable price, 'none' = the vendor's "no price" (empty, 0, plain text like N/A), 'bad' = something that holds a price we cannot read. */
export const priceKind = (v) => {
  if (v === undefined || v === null || v === '') return 'none';
  const n = num(v);
  if (n !== null) return n > 0 ? 'ok' : n === 0 ? 'none' : 'bad';
  if (typeof v === 'string') return /\d/.test(v) ? 'bad' : 'none';
  return 'bad'; // objects, arrays, booleans
};
export const r2 = (x) => Math.round(Number((x * 100).toPrecision(12))) / 100; // the toPrecision step removes floating-point noise before rounding
