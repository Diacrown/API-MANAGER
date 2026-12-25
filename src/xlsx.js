// Reads an Excel .xlsx workbook (a zip of XML files) into a table, with no dependencies.
// Safe by construction: the file is never extracted to disk, every unzipped part has a size cap (zip bombs), and only the data of the first visible sheet is read.
import zlib from 'node:zlib';
import { CsvError, tableToRows } from './csv.js';

const MAX_ENTRY = { sheet: 150_000_000, strings: 80_000_000, small: 5_000_000 };
const MAX_ROWS = 500_000, MAX_COLS = 200, MAX_CELL = 5000;

/** The central directory of a zip: [{ name, method, csize, usize, offset, flags }]. Zip64 and encrypted archives are refused with a plain message. */
function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new CsvError('This is not a valid Excel (.xlsx) file');
  const count = buf.readUInt16LE(eocd + 10), dirSize = buf.readUInt32LE(eocd + 12), dirAt = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || dirAt === 0xffffffff) throw new CsvError('This Excel file is too large or uses an unsupported zip format. Save it again as .xlsx, or as CSV.');
  if (dirAt + dirSize > buf.length || count > 5000) throw new CsvError('This is not a valid Excel (.xlsx) file');
  const out = []; let p = dirAt;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new CsvError('This is not a valid Excel (.xlsx) file');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), offset = buf.readUInt32LE(p + 42);
    out.push({ name: buf.toString('utf8', p + 46, p + 46 + nl), flags, method, csize, usize, offset });
    p += 46 + nl + el + cl;
  }
  return out;
}
function readEntry(buf, e, cap) {
  if (e.flags & 1) throw new CsvError('This Excel file is password-protected. Remove the password (File > Info > Protect Workbook) and upload it again.');
  if (e.usize > cap) throw new CsvError('This Excel file is too large once unpacked. Remove unused sheets or columns, or save it as CSV.');
  const at = e.offset;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) throw new CsvError('This is not a valid Excel (.xlsx) file');
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const data = buf.subarray(start, start + e.csize);
  if (e.method === 0) return data;
  if (e.method !== 8) throw new CsvError('This Excel file uses an unsupported compression. Save it again as .xlsx, or as CSV.');
  try { return zlib.inflateRawSync(data, { maxOutputLength: cap }); }
  catch (err) { throw new CsvError(err?.code === 'ERR_BUFFER_TOO_LARGE' ? 'This Excel file is too large once unpacked. Remove unused sheets or columns, or save it as CSV.' : 'This Excel file is damaged'); }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s) => (s.includes('&') || s.includes('_x') ? s
  .replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (m, hex, dec, name) => { if (name) return ENT[name]; const cp = hex ? parseInt(hex, 16) : Number(dec); try { return String.fromCodePoint(cp); } catch { return ''; } })
  .replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16))) : s); // Excel's own escape for control characters
const DAMAGED = () => new CsvError('This Excel file is damaged (unfinished XML). Open it in Excel and save it again as .xlsx, or save it as CSV.');

// ---- A small, strictly LINEAR XML scanner. Regular expressions with lazy "anything up to the closing tag" are quadratic when tags are left open
// (a 2 KB crafted file could freeze the server for minutes), so every search here only ever moves forward with indexOf, and an unfinished tag is an error.
const isBoundary = (c) => c === ' ' || c === '>' || c === '/' || c === '\t' || c === '\n' || c === '\r';
/** Yields { attrs, body } for each <name ...>...</name> (body is '' for <name/>), from `from`, in order. Never rescans. */
function* elements(xml, name, from = 0, to = xml.length) {
  const open = `<${name}`; let i = from;
  while (true) {
    i = xml.indexOf(open, i);
    if (i < 0 || i >= to) return;
    const after = xml[i + open.length];
    if (after === undefined || !isBoundary(after)) { i += open.length; continue; } // <row vs <rowBreaks
    const gt = xml.indexOf('>', i + open.length);
    if (gt < 0 || gt >= to) throw DAMAGED();
    const selfClosing = xml.charCodeAt(gt - 1) === 47; // '/'
    const attrs = xml.slice(i + open.length, selfClosing ? gt - 1 : gt);
    if (selfClosing) { yield { attrs, body: '' }; i = gt + 1; continue; }
    const close = xml.indexOf(`</${name}>`, gt + 1);
    if (close < 0 || close >= to + `</${name}>`.length) throw DAMAGED();
    yield { attrs, body: xml.slice(gt + 1, close) };
    i = close + name.length + 3;
  }
}
const firstElement = (xml, name) => { for (const e of elements(xml, name)) return e; return null; };
const attr = (tag, name) => {
  let i = 0;
  while ((i = tag.indexOf(name, i)) >= 0) {
    const before = tag[i - 1], eq = i + name.length;
    if ((i === 0 || /[\s:]/.test(before)) && tag[eq] === '=' && (tag[eq + 1] === '"' || tag[eq + 1] === "'")) {
      const q = tag[eq + 1], end = tag.indexOf(q, eq + 2);
      return end < 0 ? undefined : unescapeXml(tag.slice(eq + 2, end));
    }
    i = eq;
  }
  return undefined;
};
/** Text of all <t> elements in a shared string / inline string (rich text runs are joined; phonetic hints are skipped). */
function textOf(xml) {
  let src = xml;
  if (src.includes('<rPh')) { let out = '', pos = 0; for (let i = src.indexOf('<rPh'); i >= 0; i = src.indexOf('<rPh', pos)) { out += src.slice(pos, i); const e = src.indexOf('</rPh>', i); if (e < 0) throw DAMAGED(); pos = e + 6; } src = out + src.slice(pos); }
  let out = ''; for (const e of elements(src, 't')) out += unescapeXml(e.body);
  return out;
}

const colIndex = (ref) => { let n = 0; for (const ch of ref) { const c = ch.charCodeAt(0) - 64; if (c < 1 || c > 26) break; n = n * 26 + c; } return n - 1; };

// ---- number formats: a number is a date, a time or a percentage only if its cell format says so ----
const BUILTIN = new Map([[9, ['pct', 0]], [10, ['pct', 2]], [14, ['d']], [15, ['d']], [16, ['d']], [17, ['d']], [22, ['dt']], [18, ['t']], [19, ['t']], [20, ['t']], [21, ['t']], [45, ['t']], [46, ['t']], [47, ['t']], [27, ['d']], [28, ['d']], [29, ['d']], [30, ['d']], [31, ['d']], [32, ['t']], [33, ['t']], [34, ['t']], [35, ['t']], [36, ['d']], [50, ['d']], [51, ['d']], [52, ['d']], [53, ['d']], [54, ['d']], [55, ['t']], [56, ['t']], [57, ['d']], [58, ['d']]]);
function classify(code) {
  const c = String(code).replace(/"[^"]*"|\\.|_.|\*./g, '').replace(/\[(?!h\]|hh\]|m\]|mm\]|s\]|ss\])[^\]]*\]/gi, ''); // quoted text, escapes, colours and locale tags out
  if (/^general/i.test(c.trim())) return null;
  if (c.includes('%')) { const m = /\.(0+|#+)[^%]*%/.exec(c); return ['pct', m ? m[1].length : 0]; }
  const hasTime = /[hs]/i.test(c), hasDate = /[yd]/i.test(c) || (/m/i.test(c) && !hasTime);
  if (hasDate && hasTime) return ['dt']; if (hasDate) return ['d']; if (hasTime) return ['t'];
  return null;
}
function styleKinds(stylesXml) {
  const custom = new Map();
  for (const e of elements(stylesXml, 'numFmt')) { const id = Number(attr(e.attrs, 'numFmtId')), code = attr(e.attrs, 'formatCode'); if (Number.isFinite(id) && code !== undefined) custom.set(id, code); }
  const cx = firstElement(stylesXml, 'cellXfs'); const kinds = [];
  if (cx) for (const e of elements(cx.body, 'xf')) { const id = Number(attr(e.attrs, 'numFmtId') ?? 0); kinds.push(custom.has(id) ? classify(custom.get(id)) : BUILTIN.get(id) ?? null); }
  return kinds;
}
const pad = (n) => String(n).padStart(2, '0');
function serialToText(v, kind, date1904) {
  if (kind[0] === 't') { // a time of day (or elapsed time): h:mm:ss
    if (v < 0) return String(v);
    const total = Math.round(v * 86400); return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
  }
  if (v < 0 || v >= 2958466) return String(v); // not a real date
  const days = Math.floor(v), frac = v - days;
  const ms = date1904 ? Date.UTC(1904, 0, 1) + days * 86_400_000 : Date.UTC(1899, 11, 30) + (days < 60 ? days + 1 : days) * 86_400_000; // Excel counts a non-existent 29 Feb 1900
  const d = new Date(ms + Math.round(frac * 86_400_000));
  if (Number.isNaN(d.getTime())) return String(v);
  const iso = d.toISOString();
  return frac > 0 ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 10);
}
const numberText = (raw) => { const n = Number(raw); if (!Number.isFinite(n)) return raw; return /^-?\d+$/.test(raw) ? raw : String(+n.toPrecision(15)); }; // 1.1000000000000001 -> 1.1
const percentText = (raw, decimals) => { const n = Number(raw); if (!Number.isFinite(n)) return raw; return `${(+(n * 100).toPrecision(15)).toFixed(Math.min(decimals, 6))}%`; }; // 0.62 formatted 0% -> "62%", like the CSV export

/** Parses a workbook buffer into { rows, columns, sheet, sheets }. Reads the first visible sheet unless `sheet` names another. */
export function parseXlsx(buf, { sheet } = {}) {
  const entries = new Map(zipEntries(buf).map((e) => [e.name, e]));
  const need = (name, cap = MAX_ENTRY.small) => { const e = entries.get(name); return e ? readEntry(buf, e, cap).toString('utf8') : null; };
  const wb = need('xl/workbook.xml');
  if (!wb) throw new CsvError('This is not an Excel (.xlsx) workbook');
  const rels = need('xl/_rels/workbook.xml.rels') ?? '';
  const relTarget = new Map();
  for (const e of elements(rels, 'Relationship')) { const id = attr(e.attrs, 'Id'), tg = attr(e.attrs, 'Target'), ty = attr(e.attrs, 'Type') ?? ''; if (id && tg) relTarget.set(id, { tg, worksheet: !ty || /\/worksheet$/.test(ty) }); }
  const sheets = [];
  for (const e of elements(wb, 'sheet')) {
    const rid = attr(e.attrs, 'r:id') ?? attr(e.attrs, 'id'), name = attr(e.attrs, 'name'), state = attr(e.attrs, 'state') ?? 'visible';
    const rel = relTarget.get(rid); if (!name || !rel) continue;
    if (!rel.worksheet) continue; // chart sheets and the like hold no cells
    const tg = rel.tg.startsWith('/') ? rel.tg.slice(1) : `xl/${rel.tg.replace(/^\.\//, '')}`;
    if (tg.includes('..')) continue;
    sheets.push({ name, target: tg, hidden: state !== 'visible' });
  }
  if (!sheets.length) throw new CsvError('This workbook has no readable sheets. If it was made by another program, open it in Excel and save it again as .xlsx, or save it as CSV.');
  const visible = sheets.filter((s) => !s.hidden);
  const chosen = sheet ? sheets.find((s) => s.name === sheet) : visible[0];
  if (!chosen) throw new CsvError(sheet ? `There is no sheet called "${sheet}"` : 'This workbook has only hidden sheets');
  let date1904 = false; for (const e of elements(wb, 'workbookPr')) { const v = attr(e.attrs, 'date1904'); date1904 = v === '1' || v === 'true'; }

  const strings = [];
  const ss = entries.get('xl/sharedStrings.xml');
  if (ss) { const xml = readEntry(buf, ss, MAX_ENTRY.strings).toString('utf8'); for (const e of elements(xml, 'si')) strings.push(textOf(e.body)); }
  const styles = need('xl/styles.xml', MAX_ENTRY.strings); const kinds = styles ? styleKinds(styles) : [];

  const se = entries.get(chosen.target);
  if (!se) throw new CsvError('The sheet data is missing from this workbook');
  const xml = readEntry(buf, se, MAX_ENTRY.sheet).toString('utf8');
  const table = []; let rowNo = 0;
  for (const row of elements(xml, 'row')) {
    if (++rowNo > MAX_ROWS + 1) throw new CsvError(`More than ${MAX_ROWS.toLocaleString()} rows`);
    if (attr(row.attrs, 'hidden') === '1' && table.length) continue; // hidden rows (a filtered list) are left out, as they are on screen
    const rec = []; let next = 0, any = false;
    for (const cell of elements(row.body, 'c')) {
      const ref = attr(cell.attrs, 'r'), idx = ref ? colIndex(ref) : next; next = idx + 1;
      if (idx >= MAX_COLS) throw new CsvError(`More than ${MAX_COLS} columns`);
      if (idx < 0) continue;
      const t = attr(cell.attrs, 't'); let v = '';
      if (t === 'inlineStr') v = textOf(cell.body);
      else {
        const vm = firstElement(cell.body, 'v'); if (!vm) continue;
        const raw = unescapeXml(vm.body);
        if (raw === '') continue; // a formula with no stored result
        if (t === 's') v = strings[Number(raw)] ?? '';
        else if (t === 'str') v = raw;
        else if (t === 'b') v = raw === '1' ? 'TRUE' : 'FALSE';
        else if (t === 'e') v = '';
        else {
          const kind = kinds[Number(attr(cell.attrs, 's') ?? 0)], n = Number(raw);
          v = kind && Number.isFinite(n) ? (kind[0] === 'pct' ? percentText(raw, kind[1]) : serialToText(n, kind, date1904)) : numberText(raw);
        }
      }
      if (v.length > MAX_CELL) throw new CsvError('A cell is longer than 5000 characters');
      if (v !== '') { rec[idx] = v; any = true; }
    }
    if (any) { for (let i = 0; i < rec.length; i++) rec[i] ??= ''; table.push(rec); }
  }
  if (table.length < 2) throw new CsvError(table.length ? 'The sheet has a header row but no stones' : `The sheet "${chosen.name}" is empty`);
  const out = tableToRows(table);
  return { ...out, sheet: chosen.name, sheets: visible.map((s) => s.name) };
}

export const isXlsx = (buf) => Buffer.isBuffer(buf) && buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
export const isOldExcel = (buf) => Buffer.isBuffer(buf) && buf.length > 8 && buf.readUInt32BE(0) === 0xd0cf11e0;
