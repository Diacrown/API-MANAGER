// Turns whatever a supplier returns (JSON / XML / CSV text, or an already-parsed object) into an array of row objects.
import { XMLParser } from 'fast-xml-parser';

export class PayloadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PayloadError';
  }
}

const xml = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false });
/** XML text -> plain object (used to read a token out of an XML login reply). */
export const parseXmlText = (text) => xml.parse(text);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** Follow a path like "data.items", "@odata.nextLink" (keys that contain dots) or "links[0].next". */
export function dig(o, path) {
  if (!path) return undefined;
  const segs = String(path).split('.');
  const walk = (cur, i) => {
    if (i >= segs.length) return cur;
    if (cur == null || typeof cur !== 'object') return undefined;
    for (let j = segs.length; j > i; j--) {
      const key = segs.slice(i, j).join('.');
      if (Object.hasOwn(cur, key)) { const r = walk(cur[key], j); if (r !== undefined) return r; }
    }
    const m = /^(.*?)((?:\[\d+\])+)$/.exec(segs[i]);
    if (m) { let v = m[1] ? cur[m[1]] : cur; for (const ix of m[2].match(/\d+/g)) v = v == null ? v : v[Number(ix)]; return walk(v, i + 1); }
    return undefined;
  };
  return walk(o, 0);
}

const ERR_KEYS = new Set(['error', 'errors', 'message', 'msg', 'detail', 'details', 'status', 'code', 'success', 'statuscode', 'errormessage', 'description', 'reason', 'result']);
/** A small object made only of error-ish keys is the vendor saying "no" (bad login, quota...), not a stock record. */
function errorText(o) {
  const keys = Object.keys(o);
  if (!keys.length || keys.length > 4 || !keys.every((k) => ERR_KEYS.has(k.toLowerCase()))) return null;
  const pick = ['error', 'errormessage', 'message', 'msg', 'detail', 'description', 'reason', 'status'].map((k) => keys.find((x) => x.toLowerCase() === k)).find((k) => k && o[k] !== '' && o[k] != null && typeof o[k] !== 'object');
  const failed = o.success === false || String(o.success).toLowerCase() === 'false' || keys.some((k) => /^(error|errors|errormessage)$/i.test(k) && o[k]);
  return failed || keys.every((k) => /^(message|msg|detail|details|description|reason|status|code|statuscode)$/i.test(k)) ? (pick ? String(o[pick]) : 'the vendor returned an error') : null;
}

function findRecords(node, { noSingle = false } = {}) {
  const queue = [node];
  while (queue.length) {
    const cur = queue.shift();
    if (Array.isArray(cur)) {
      if (cur.length && cur.every(isObj)) return cur;
      queue.push(...cur);
    } else if (isObj(cur)) {
      for (const [k, v] of Object.entries(cur)) if (k !== 'schema' && v !== null && typeof v === 'object') queue.push(v);
    }
  }
  if (noSingle) return [];
  // No repeated element: a single record (e.g. a one-row DataSet) -> descend to the object whose values are all scalars.
  let cur = node;
  while (isObj(cur)) {
    const kids = Object.entries(cur).filter(([k]) => k !== 'schema');
    if (kids.length && kids.every(([, v]) => v === null || typeof v !== 'object')) {
      if (kids.every(([, v]) => v === null || v === '')) return []; // an empty element such as <NewDataSet/> means "no rows"
      const why = errorText(cur);
      if (why) throw new PayloadError(`The vendor answered with an error instead of stock: ${why}`);
      return [cur];
    }
    if (kids.length !== 1) break;
    cur = kids[0][1];
  }
  return [];
}

function pickRecords(data, recordPath, opts = {}) {
  // A vendor status line such as {"MESSAGE":[{"ErrorMessage":"Invalid token","ErrorCode":"0"}],"TABLE":[]} must say what it says, not "0 stones".
  // If the stone list itself is full, the list wins whatever wording the status uses ("OK", "Done"...).
  const status = isObj(data) && Array.isArray(data.MESSAGE) && isObj(data.MESSAGE[0]) ? data.MESSAGE[0].ErrorMessage : null;
  const bad = typeof status === 'string' && status.trim() && !/^success/i.test(status.trim()) ? status.trim().slice(0, 200) : null;
  if (!bad) return pickRows(data, recordPath, opts);
  let rows = [];
  try { rows = pickRows(data, recordPath, opts); } catch (e) { if (!(e instanceof PayloadError)) throw e; }
  if (rows.length) return rows;
  throw new PayloadError(`The vendor answered with an error instead of stock: ${bad}`);
}

function pickRows(data, recordPath, { json = false } = {}) {
  const scoped = recordPath ? dig(data, recordPath) : data;
  if (recordPath && scoped === undefined) throw new PayloadError(`recordPath "${recordPath}" not found in supplier response`);
  if (Array.isArray(scoped)) return scoped.map((r) => (isObj(r) ? r : { value: r }));
  // A top-level JSON object with no list in it is an envelope (error / "no data"), never a stock record - unless the admin pointed at it.
  if (json && !recordPath && isObj(scoped)) {
    const rows = findRecords({ ...scoped }, { noSingle: true });
    if (!rows.length) { const why = errorText(scoped); if (why) throw new PayloadError(`The vendor answered with an error instead of stock: ${why}`); }
    return rows;
  }
  return findRecords(scoped);
}

function parseCsv(text, delimiter) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  const [head, ...rest] = rows;
  if (!head) return [];
  const keys = head.map((h) => h.trim());
  return rest.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

export function parsePayload(result, { recordPath } = {}) {
  if (isObj(result) || Array.isArray(result)) return { format: 'soap-object', rows: pickRecords(result, recordPath) };
  const t = String(result ?? '').replace(/^﻿/, '').trim();
  if (!t) return { format: 'empty', rows: [] };
  if (t[0] === '{' || t[0] === '[') {
    try { return { format: 'json', rows: pickRecords(JSON.parse(t), recordPath, { json: true }) }; } catch (e) { if (e instanceof PayloadError) throw e; }
  }
  if (t[0] === '<') return { format: 'xml', rows: pickRecords(xml.parse(t), recordPath) };
  const first = t.split(/\r?\n/, 1)[0];
  if (!t.includes('\n')) {
    // A lone header line (CSV with zero data rows) is "no stock", not an error. Require several short column-like names so a sentence is not mistaken for one.
    for (const d of ['\t', '|', ';', ',']) {
      const cols = first.split(d).map((c) => c.trim());
      if (cols.length >= 3 && cols.every((c) => /^[\w .#%/()-]{1,40}$/.test(c) && c.split(' ').length <= 3)) return { format: 'csv', rows: [] };
    }
  }
  if (t.includes('\n')) {
    const delim = ['\t', '|', ';', ','].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0];
    if (delim[1] > 1) return { format: 'csv', rows: parseCsv(t, delim[0]) };
  }
  // Short plain text is usually the supplier's way of saying "invalid login" / "no data".
  throw new PayloadError(`Supplier returned text that is not JSON, XML or CSV: "${t.slice(0, 200)}"`);
}
