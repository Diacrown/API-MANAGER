// CSV reader for stock files a vendor sends by email or download (no API). Export an Excel sheet as "CSV" to use it here.
const MAX_ROWS = 500_000, MAX_COLS = 200, MAX_CELL = 5000;

export class CsvError extends Error { constructor(message) { super(message); this.name = 'CsvError'; } }

/** Comma, semicolon, tab or pipe: whichever appears most often in the first line (outside quotes). */
function detectDelimiter(text) {
  const counts = { ',': 0, ';': 0, '\t': 0, '|': 0 };
  let q = false;
  for (let i = 0; i < text.length && i < 20000; i++) {
    const c = text[i];
    if (c === '"') q = !q;
    else if (!q && (c === '\n' || c === '\r')) break;
    else if (!q && c in counts) counts[c]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

/** Bytes of a text file to a string: UTF-8 (with or without BOM), UTF-16 (Excel's "Unicode Text"), or the Windows-1252 that older Excel writes when "CSV" is chosen. */
export function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  const s = new TextDecoder('utf-8').decode(buf);
  return s.includes('\ufffd') ? new TextDecoder('windows-1252').decode(buf) : s;
}

/** Parses CSV text into an array of objects keyed by the header row. Throws CsvError with a plain message for anything unusable. */
export function parseCsv(input) {
  if (typeof input !== 'string') throw new CsvError('The file is not text');
  let text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (text.includes('\u0000')) throw new CsvError('This looks like a binary file (an Excel .xlsx?). Save it as CSV first.');
  if (!text.trim()) throw new CsvError('The file is empty');
  const d = detectDelimiter(text);
  const records = [];
  let row = [], cell = '', q = false, i = 0;
  const n = text.length;
  const endCell = () => { if (cell.length > MAX_CELL) throw new CsvError('A cell is longer than 5000 characters - is this really a CSV file?'); row.push(cell); cell = ''; if (row.length > MAX_COLS) throw new CsvError(`More than ${MAX_COLS} columns - is this really a CSV file?`); };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0].trim() !== '') records.push(row); // blank lines are skipped
    row = [];
    if (records.length > MAX_ROWS + 1) throw new CsvError(`More than ${MAX_ROWS.toLocaleString()} rows`);
  };
  while (i < n) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i += 2; continue; } q = false; i++; continue; }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === '') { q = true; i++; continue; }
    if (c === d) { endCell(); i++; continue; }
    if (c === '\r') { endRow(); i += text[i + 1] === '\n' ? 2 : 1; continue; }
    if (c === '\n') { endRow(); i++; continue; }
    cell += c; i++;
  }
  if (q) throw new CsvError('A quoted value is never closed (a stray " character) - check the file');
  if (cell !== '' || row.length) endRow();
  const out = tableToRows(records);
  out.delimiter = d === '\t' ? 'tab' : d;
  return out;
}

/** Turns a table (array of arrays of text; first row = headers) into stone objects. Shared by the CSV and Excel readers. */
export function tableToRows(records) {
  if (records.length < 2) throw new CsvError('The file needs a header row and at least one stone');
  const seen = new Map();
  const headers = records[0].map((h, idx) => {
    const base = String(h ?? '').trim() || `column${idx + 1}`;
    let name = base;
    if (seen.has(base)) { let c = seen.get(base); do { c += 1; name = `${base}_${c}`; } while (seen.has(name)); seen.set(base, c); }
    seen.set(name, 1);
    return name;
  });
  if (headers.some((h) => /^(__proto__|constructor|prototype)$/.test(h))) throw new CsvError('A column has a reserved name');
  const rows = [];
  for (let r = 1; r < records.length; r++) {
    const rec = records[r];
    const o = Object.create(null);
    for (let c = 0; c < headers.length; c++) { const v = String(rec[c] ?? '').trim(); if (v !== '') o[headers[c]] = v; }
    if (Object.keys(o).length) rows.push({ ...o });
  }
  if (!rows.length) throw new CsvError('The file has a header row but no stones');
  return { rows, delimiter: null, columns: headers };
}
