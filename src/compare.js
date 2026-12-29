// Compares the saved stock of several vendors, field by field: how complete each column is, which words each vendor uses
// ("ROUND" vs "RD"), and whether prices add up. Read-only: it works on stones already saved, never calls a vendor, and prints
// counts and percentages only (no credentials, no individual stones).

export const CORE = [
  'stockId', 'shape', 'carat', 'color', 'clarity', 'cut', 'polish', 'symmetry', 'fluorescence', 'lab', 'certificateNo', 'certificateUrl',
  'pricePerCarat', 'totalPrice', 'rapPrice', 'discount', 'measurements', 'depthPct', 'tablePct', 'ratio', 'imageUrl', 'videoUrl',
];
const NUMERIC = ['carat', 'pricePerCarat', 'totalPrice', 'rapPrice', 'discount', 'depthPct', 'tablePct', 'ratio'];
const VOCAB = ['shape', 'color', 'clarity', 'cut', 'polish', 'symmetry', 'fluorescence', 'lab'];
const KEY_FIELDS = new Set(['stockId', 'carat', 'shape', 'color', 'clarity', 'pricePerCarat', 'totalPrice']); // missing here is serious
const MAX_WORDS = 200; // distinct words remembered per field

const PLACEHOLDER = /^(n\/?a|null|undefined|nil|-+|\?+)$/i; // what vendors write when they have nothing ("NONE" is a real fluorescence grade, so it is not here)
const ZERO = /^0+([.*x/-]0+)*$/; // 0, 0.00, 0*0*0

/** True when the value is a real value for that field: not blank, not a placeholder, not a zero that means "unknown". */
export function has(v, field) {
  if (v === undefined || v === null) return false;
  if (typeof v === 'number') return Number.isFinite(v) && (v !== 0 || field === 'discount');
  if (typeof v === 'string') { const t = v.trim(); return t !== '' && !PLACEHOLDER.test(t) && (field === 'discount' || !ZERO.test(t)); }
  return false; // booleans, lists and objects are not stone values
}
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

/** Facts about one vendor's list of stones. */
export function analyse(items) {
  const n = items.length;
  const fill = {}, numericBad = {}, vocab = {};
  for (const f of CORE) {
    let filled = 0;
    for (const r of items) if (has(r[f], f)) filled++;
    fill[f] = pct(filled, n);
  }
  for (const f of NUMERIC) {
    let filled = 0, bad = 0;
    for (const r of items) if (has(r[f], f)) { filled++; if (typeof r[f] !== 'number') bad++; }
    numericBad[f] = { filled, bad };
  }
  for (const f of VOCAB) {
    const c = new Map();
    for (const r of items) if (has(r[f], f)) { const k = String(r[f]).trim(); if (c.has(k) || c.size < MAX_WORDS) c.set(k, (c.get(k) ?? 0) + 1); }
    vocab[f] = { distinct: c.size, top: [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k]) => k), all: [...c.keys()] };
  }
  const ppc = [];
  let min = Infinity, max = -Infinity; // loops, not Math.min(...list): a spread of 130,000+ values overflows the stack
  for (const r of items) { const v = r.pricePerCarat; if (typeof v === 'number' && v > 0) { ppc.push(v); if (v < min) min = v; if (v > max) max = v; } }
  let checked = 0, ok = 0;
  for (const r of items) {
    const { pricePerCarat: p, carat: c, totalPrice: t } = r;
    if ([p, c, t].every((v) => typeof v === 'number' && v > 0)) { checked++; if (Math.abs(t - p * c) / t <= 0.02) ok++; }
  }
  const disc = items.map((r) => r.discount).filter((v) => typeof v === 'number' && Number.isFinite(v) && v !== 0);
  const ids = items.map((r) => r.stockId).filter((v) => has(v, 'stockId')).map(String);
  const keys = new Set();
  for (const r of items) for (const k of Object.keys(r)) keys.add(k);
  return {
    count: n, fill, numericBad, vocab, dupIds: ids.length - new Set(ids).size,
    price: ppc.length ? { min, median: median(ppc), max, zeroOrMissing: n - ppc.length } : null,
    totalCheck: { checked, ok },
    discount: disc.length ? { count: disc.length, median: median(disc), negShare: disc.filter((v) => v < 0).length / disc.length } : null,
    extraFields: [...keys].filter((k) => !CORE.includes(k)).sort(),
  };
}

/**
 * Things worth telling the vendor (or fixing in the field mapping). `refIds` is the group the others are measured against
 * (the live vendors); a vendor is never compared with itself, and a vendor outside the group is compared with all of it.
 */
export function findings(reports, refIds = Object.keys(reports)) {
  const out = [];
  const ids = Object.keys(reports);
  for (const id of ids) {
    const me = reports[id];
    const peers = refIds.filter((o) => o !== id).map((o) => reports[o]).filter((r) => r && r.count);
    if (!me.count) { out.push({ id, level: 'problem', text: 'no stones saved' }); continue; }
    if (me.dupIds) out.push({ id, level: 'warn', text: `${me.dupIds} stones share a stock id with another stone` });
    for (const f of CORE) {
      if (me.fill[f] >= 90) continue;
      const full = peers.filter((o) => o.fill[f] >= 90).length; // the comparison vendors agree this column is normally there
      if (full >= 1 && full >= peers.length * (2 / 3)) out.push({ id, level: KEY_FIELDS.has(f) ? (me.fill[f] < 50 ? 'problem' : 'warn') : 'gap', text: `${f} is filled for ${me.fill[f]}% of stones (${full} of the ${peers.length} vendor${peers.length === 1 ? '' : 's'} compared with ${full === 1 && peers.length === 1 ? 'has' : 'have'} it for 90% or more)` });
    }
    for (const f of NUMERIC) { const { filled, bad } = me.numericBad[f]; if (bad) out.push({ id, level: 'problem', text: `${f} is text instead of a number on ${bad} of ${filled} stones` }); }
    if (!me.price) out.push({ id, level: 'problem', text: 'no usable price per carat on any stone' });
    else if (me.price.zeroOrMissing > me.count * 0.05) out.push({ id, level: 'warn', text: `${me.price.zeroOrMissing} stones (${pct(me.price.zeroOrMissing, me.count)}%) have no usable price per carat` });
    if (me.totalCheck.checked >= 10 && pct(me.totalCheck.ok, me.totalCheck.checked) < 95) out.push({ id, level: 'warn', text: `price per carat x carat equals the total price for only ${pct(me.totalCheck.ok, me.totalCheck.checked)}% of stones. The price column may be the list price, or the total in another unit. (A markup that rounds prices up also causes this: check with no markup set.)` });
    const om = median(peers.map((o) => o.price?.median).filter((v) => v > 0));
    if (me.price && om && (me.price.median > om * 6 || me.price.median < om / 6)) out.push({ id, level: 'info', text: `median price per carat ${Math.round(me.price.median)} is very different from the others' (${Math.round(om)}): a different kind of stone (for example lab-grown) is normal, otherwise check the currency and whether the price is net or list` });
  }
  const dv = ids.filter((i) => reports[i].discount && reports[i].discount.count >= 10);
  const neg = dv.filter((i) => reports[i].discount.negShare >= 0.9), pos = dv.filter((i) => reports[i].discount.negShare <= 0.1);
  if (neg.length && pos.length) out.push({ id: null, level: 'warn', text: `discount sign differs: ${neg.join(', ')} write discounts as negative numbers, ${pos.join(', ')} as positive` });
  for (const f of VOCAB) { // a vendor whose words (30% or more of them, at least one) are used by no other vendor
    const have = ids.filter((i) => reports[i].vocab[f].distinct);
    if (have.length < 2) continue;
    const odd = [];
    for (const i of have) {
      const mine = reports[i].vocab[f].all, others = new Set(have.filter((o) => o !== i).flatMap((o) => reports[o].vocab[f].all.map((w) => w.toUpperCase())));
      const only = mine.filter((w) => !others.has(w.toUpperCase()));
      if (only.length && only.length / mine.length >= 0.3) odd.push(`${i} uses ${only.slice(0, 4).join(', ')}`);
    }
    if (odd.length) out.push({ id: null, level: 'info', text: `${f}: vendors write it with different words (${odd.join('; ')}). The hub passes the words through as they come; ask your partners if they need one style.` });
  }
  return out;
}

const col = (s, w) => String(s).slice(0, w).padEnd(w);
const short = (id) => id.slice(0, 15);

/** The report as plain text for a terminal. */
export function render(reports, names = {}, { refIds } = {}) {
  const ids = Object.keys(reports);
  if (!ids.length) return 'No saved stock found. Run auto-setup on a vendor first.\n';
  const ref = refIds ?? ids, W = 16, L = [];
  L.push(`Vendors compared: ${ids.map((i) => `${names[i] ?? i} (${reports[i].count} stones)`).join(', ')}`);
  if (ref.length < ids.length) L.push(`Each vendor is measured against: ${ref.map((i) => names[i] ?? i).join(', ')}`);
  L.push("Prices are the figures your feed would publish: the vendor's price plus your markup if one is set. Compare patterns, not exact figures.", '');
  L.push('HOW COMPLETE EACH FIELD IS (% of stones that have a real value; blanks, N/A and 0 do not count)');
  L.push(col('field', 16) + ids.map((i) => col(short(i), W)).join(''));
  for (const f of CORE) L.push(col(f, 16) + ids.map((i) => col(reports[i].count ? `${reports[i].fill[f]}%` : '-', W)).join(''));
  L.push('', 'PRICE PER CARAT (published): lowest / median / highest, and the price x carat = total check');
  for (const i of ids) {
    const r = reports[i];
    const p = r.price ? `${Math.round(r.price.min)} / ${Math.round(r.price.median)} / ${Math.round(r.price.max)}` : 'none';
    const t = r.totalCheck.checked ? `${pct(r.totalCheck.ok, r.totalCheck.checked)}% of ${r.totalCheck.checked} stones add up` : 'no total price to check';
    L.push(`  ${col(short(i), 16)} ${col(p, 28)} ${t}`);
  }
  L.push('', 'DISCOUNT: median, and how many are negative');
  for (const i of ids) { const d = reports[i].discount; L.push(`  ${col(short(i), 16)} ${d ? `median ${Math.round(d.median * 10) / 10}, ${Math.round(d.negShare * 100)}% negative (${d.count} stones)` : 'no discount values'}`); }
  L.push('', 'THE WORDS EACH VENDOR USES (most common first)');
  for (const f of VOCAB) {
    L.push(`  ${f}`);
    for (const i of ids) { const v = reports[i].vocab[f]; L.push(`    ${col(short(i), 16)} ${v.distinct ? `${v.top.join(', ')}${v.distinct > v.top.length ? `  (+${v.distinct - v.top.length} more)` : ''}` : '(empty)'}`); }
  }
  L.push('', 'EXTRA COLUMNS A VENDOR HAS (beyond the standard ones above)');
  for (const i of ids) L.push(`  ${col(short(i), 16)} ${reports[i].extraFields.join(', ') || '(none)'}`);
  const fs = findings(reports, ref);
  L.push('', 'WHAT TO LOOK AT');
  if (!fs.length) L.push('  Nothing stands out.');
  for (const lv of ['problem', 'warn', 'gap', 'info']) for (const f of fs.filter((x) => x.level === lv)) L.push(`  [${lv.toUpperCase()}] ${f.id === null ? 'All vendors' : (names[f.id] ?? f.id)}: ${f.text}`);
  return `${L.join('\n')}\n`;
}
