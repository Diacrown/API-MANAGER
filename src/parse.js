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


const LOOKS_JSON = /^(\{\s*"|\[\s*(\{|\[|"|-?\d|\]|true|false|null))/; // how real JSON begins: an object's first key, or an array's first value
const ESC = { '"': 1, '\\': 1, '/': 1, b: 1, f: 1, n: 1, r: 1, t: 1 };
/** Repairs the usual small defects of vendor JSON. Never invents data: it only escapes, drops or nulls the offending characters. */
export function repairJson(t) {
  let out = '', inStr = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr) {
      if (c === '\\') {
        const n = t[i + 1];
        if (n !== undefined && ESC[n]) { out += c + n; i++; }
        else if (n === "'") { out += "'"; i++; } // \' as some servers write an apostrophe
        else if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(t.slice(i + 2, i + 6))) { out += t.slice(i, i + 6); i += 5; }
        else out += '\\\\'; // a lone backslash (a path, \x, \') is kept as a backslash
      } else if (c === '"') { inStr = false; out += c; }
      else if (c < ' ') out += c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
      else out += c;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === ',') { let j = i + 1; while (j < t.length && /\s/.test(t[j])) j++; const prev = out.trimEnd().slice(-1); if ((t[j] === ']' || t[j] === '}') && prev !== '[' && prev !== '{' && prev !== ',') continue; } // trailing comma (but not a lone comma in an empty list)
    const word = /^(-?Infinity|NaN|undefined)(?![A-Za-z0-9_])/.exec(t.slice(i, i + 10));
    if (word) { out += 'null'; i += word[0].length - 1; continue; }
    out += c;
  }
  return out;
}

function jsonProblem(t, e) {
  const msg = e?.message ?? '';
  const m = /position (\d+)/.exec(msg);
  const at = m ? Number(m[1]) : null;
  const extra = /after JSON/.test(msg);
  const cut = !extra && (/end of JSON input/.test(msg) || (at !== null && at >= t.length - 1));
  // The text is quoted exactly as received (the hub masks logins in it by exact match, so it must not be reshaped).
  const shown = at !== null && at > 160 ? `...${t.slice(at - 100, at + 40)}` : t.slice(0, 200);
  const why = cut ? ' It seems to be cut off before the end - ask the vendor whether the reply has a size limit.' : extra ? ' There is extra text after the end of the list.' : '';
  return `The vendor's reply looks like JSON but could not be read${at !== null ? ` (problem at character ${at} of ${t.length})` : ''}.${why} Start of the problem: "${shown}"`;
}

export function parsePayload(result, { recordPath } = {}) {
  if (isObj(result) || Array.isArray(result)) return { format: 'soap-object', rows: pickRecords(result, recordPath) };
  const t = String(result ?? '').replace(/^﻿/, '').trim();
  if (!t) return { format: 'empty', rows: [] };
  if (t[0] === '{' || t[0] === '[') {
    let data, firstError;
    try { data = JSON.parse(t); } catch (e) { firstError = e; }
    // Text such as "[ERROR] Invalid login" or a CSV whose header starts with a bracket is not JSON: it goes on to the readers below, as before.
    if (firstError && !LOOKS_JSON.test(t)) data = undefined;
    else if (firstError) {
      // Vendors often send JSON that is almost valid (a raw line break or tab inside a remark, NaN, a trailing comma, a stray backslash). Fix only those
      // defects and read it again. A reply that is cut off, or broken in any other way, is reported as such: it is never guessed at and never read as CSV.
      try { data = JSON.parse(repairJson(t)); } catch { throw new PayloadError(jsonProblem(t, firstError)); }
    }
    if (data !== undefined) return { format: 'json', rows: pickRecords(data, recordPath, { json: true }) };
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
