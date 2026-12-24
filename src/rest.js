// REST / plain-HTTP adapter: builds the request (auth, query, headers, body), follows pagination, parses each page.
import { parsePayload, PayloadError, dig, parseXmlText } from './parse.js';

export class RestError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'RestError';
    Object.assign(this, extra);
  }
}

export const HEADER_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/;
export const PARAM_RE = /^[\w.\-[\]]{1,60}$/;
export const BLOCKED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'cookie']);
const MASK = '********';
const TOKEN_RE = /^[\x21-\x7e]{1,4096}$/; // a token must be printable ASCII to be sent as a header
const MAX_ROWS = 1_000_000;
const append = (dst, src) => { for (const r of src) dst.push(r); }; // spreading into push() overflows the stack past ~100k rows

/** Every field that carries a secret (has an `env` variable): the places auto-setup can substitute alternates. */
export function restRefs(rest = {}) {
  const a = rest.auth ?? {};
  return [a.secret, a.user, a.pass, ...(a.type === 'login' ? a.fields ?? [] : []), ...(rest.pathParams ?? []), ...(rest.query ?? []), ...(rest.headers ?? []), ...(rest.body?.fields ?? [])].filter((r) => r?.env);
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
/** Set a nested value by dotted path ("data.userName") - how vendors that wrap everything in {"data":{...}} are filled in. */
export function setPath(obj, path, value) {
  const keys = String(path).split('.').filter(Boolean);
  if (!keys.length || keys.some((k) => UNSAFE.has(k))) throw new RestError(`Invalid field path "${path}"`);
  let cur = obj;
  for (const k of keys.slice(0, -1)) { if (!Object.hasOwn(cur, k) || cur[k] === null || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {}; cur = cur[k]; }
  cur[keys[keys.length - 1]] = value;
  return obj;
}
const jsonObject = (template, fields, val) => { const o = structuredClone(template ?? {}); for (const f of fields ?? []) setPath(o, f.name, val(f)); return o; };
/** Fills {name} placeholders in the endpoint path with the (URL-encoded) secret of the same name, e.g. .../GetInventory/{username}/{password}. */
function fillEndpoint(s, val) {
  const pp = s.rest?.pathParams ?? [];
  if (!pp.length) return s.endpoint;
  return s.endpoint.replace(/\{(\w+)\}/g, (m, name) => { const p = pp.find((x) => x.name === name); return p ? encodeURIComponent(val(p)) : m; });
}

export const firstPage = (s) => ({ number: s.rest?.pagination?.start ?? 1, offset: 0, cursor: null, followUrl: null });

export function buildRequest(s, valueFor, { mask = false, page, token } = {}) {
  const r = s.rest ?? {};
  const val = (ref) => (mask && ref?.env ? MASK : valueFor(ref) ?? '');
  const url = new URL(page?.followUrl ?? fillEndpoint(s, val));
  const headers = { Accept: '*/*' };
  for (const h of r.headers ?? []) headers[h.name] = val(h);
  const a = r.auth ?? { type: 'none' };
  if (a.type === 'bearer') headers.Authorization = `${a.prefix ?? 'Bearer '}${val(a.secret)}`;
  else if (a.type === 'header') headers[a.name] = `${a.prefix ?? ''}${val(a.secret)}`;
  else if (a.type === 'basic') headers.Authorization = mask ? `Basic ${MASK}` : `Basic ${Buffer.from(`${val(a.user)}:${val(a.pass)}`).toString('base64')}`;
  else if (a.type === 'query') url.searchParams.set(a.name, val(a.secret));
  else if (a.type === 'login') headers[a.headerName ?? 'Authorization'] = `${a.prefix ?? 'Bearer '}${mask ? MASK : token ?? ''}`;

  const pg = r.pagination ?? { type: 'none' };
  if (!page?.followUrl) {
    for (const q of r.query ?? []) url.searchParams.append(q.name, val(q));
    if (page && pg.type !== 'none' && pg.in !== 'body') {
      if (pg.type === 'page') url.searchParams.set(pg.param ?? 'page', String(page.number));
      if (pg.type === 'offset') url.searchParams.set(pg.param ?? 'offset', String(page.offset));
      if (pg.type === 'next' && pg.cursorParam && page.cursor) url.searchParams.set(pg.cursorParam, String(page.cursor));
      if (pg.sizeParam && pg.size) url.searchParams.set(pg.sizeParam, String(pg.size));
    }
  }
  let body;
  const method = r.method ?? 'GET';
  if (method === 'POST' && r.body?.type && r.body.type !== 'none') {
    const inBody = page && pg.type !== 'none' && pg.in === 'body' && !page.followUrl;
    const paging = (set) => {
      if (!inBody) return;
      if (pg.type === 'page') set(pg.param ?? 'page', page.number);
      if (pg.type === 'offset') set(pg.param ?? 'offset', page.offset);
      if (pg.type === 'next' && pg.cursorParam && page.cursor) set(pg.cursorParam, String(page.cursor));
      if (pg.sizeParam && pg.size) set(pg.sizeParam, pg.size);
    };
    if (r.body.type === 'json') {
      const obj = jsonObject(r.body.template, r.body.fields, val);
      paging((k, v) => setPath(obj, k, v));
      body = JSON.stringify(obj); headers['Content-Type'] = 'application/json';
    } else {
      const obj = Object.fromEntries((r.body.fields ?? []).map((f) => [f.name, val(f)]));
      paging((k, v) => { obj[k] = String(v); });
      body = new URLSearchParams(obj).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  }
  return { url: url.toString(), method, headers, body };
}

/** The first request of a "login, then fetch with the token" vendor. */
export function buildLoginRequest(s, valueFor, { mask = false } = {}) {
  const a = s.rest.auth;
  const val = (ref) => (mask && ref?.env ? MASK : valueFor(ref) ?? '');
  const headers = { Accept: 'application/json, application/xml;q=0.9, */*;q=0.5' };
  let body;
  const kind = a.bodyType ?? 'json';
  if (kind === 'header' || kind === 'query') { // GET login: the key travels in a request header (or the URL) instead of a body
    const url = new URL(a.url);
    for (const f of a.fields ?? []) { if (kind === 'header') headers[f.name] = val(f); else url.searchParams.set(f.name, val(f)); }
    return { url: url.toString(), method: 'GET', headers, body: undefined };
  }
  if (kind === 'json') { body = JSON.stringify(jsonObject(a.template, a.fields, val)); headers['Content-Type'] = 'application/json'; }
  else { body = new URLSearchParams(Object.fromEntries((a.fields ?? []).map((f) => [f.name, val(f)]))).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  return { url: a.url, method: 'POST', headers, body };
}

async function login(s, valueFor, { fetchImpl, timeoutMs, redact }) {
  const a = s.rest.auth, tokenPath = a.tokenPath ?? 'data.token';
  const res = await send(buildLoginRequest(s, valueFor), { fetchImpl, timeoutMs, redact });
  let json;
  if (res.text.trimStart().startsWith('<')) { // XML reply, e.g. <Response><Status>200</Status><Token>...</Token></Response>
    try { json = parseXmlText(res.text); } catch { throw new RestError('The login address answered with XML that could not be read.'); }
    const r = json?.Response ?? json?.response;
    if (r && typeof r === 'object' && r.Status !== undefined && String(r.Status) !== '200') throw new RestError(`Login rejected: ${redact(String(r.Message || `status ${r.Status}`)).slice(0, 200)}`);
  } else {
    try { json = JSON.parse(res.text); } catch { throw new RestError('The login address did not answer with JSON or XML - check the login URL.'); }
  }
  if (json && typeof json === 'object' && (json.success === false || (json.error && !json.success))) throw new RestError(`Login rejected: ${redact(String(json.message ?? json.error ?? 'no reason given')).slice(0, 200)}`);
  const t = dig(json, tokenPath);
  if ((typeof t !== 'string' && typeof t !== 'number') || t === '') throw new RestError(`Login answered, but no token was found at "${tokenPath}". The reply has: ${Object.keys(json && typeof json === 'object' ? json : {}).slice(0, 8).join(', ') || 'nothing'}.`);
  if (!TOKEN_RE.test(String(t))) throw new RestError('Login answered, but the token contains characters that cannot be sent in a header (spaces, line breaks or non-ASCII). Check the token path.');
  return String(t);
}

export const previewRequest = (req) =>
  `${req.method} ${req.url}\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}${req.body ? `\n\n${req.body}` : ''}`;

async function send(req, { fetchImpl, timeoutMs, redact = (x) => x }) {
  let { url } = req, method = req.method, body = req.body;
  for (let hops = 0; ; hops++) {
    let res;
    try {
      res = await fetchImpl(url, { method, headers: req.headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new RestError(`Could not reach ${new URL(url).host}: ${e.cause?.code || e.name === 'TimeoutError' ? (e.cause?.code ?? 'timed out') : redact(String(e.message)).slice(0, 200)}`, { cause: e, unreached: true });
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      const cur = new URL(url), next = loc ? new URL(loc, cur) : null;
      if (!next) throw new RestError(`HTTP ${res.status} redirect without a location`);
      const sameHost = next.origin === cur.origin || (next.hostname === cur.hostname && next.protocol === 'https:');
      if (!sameHost) throw new RestError(`The vendor redirected to another host (${next.host}). Update the endpoint URL instead of following it, so credentials are not sent elsewhere.`, { status: res.status });
      if (hops >= 3) throw new RestError('Too many redirects');
      if (res.status === 303) { method = 'GET'; body = undefined; }
      url = next.toString();
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? ' - login/key rejected' : res.status === 429 ? ' - rate limited' : '';
      throw new RestError(`HTTP ${res.status}${hint}: ${redact(text).replace(/\s+/g, ' ').slice(0, 200)}`, { status: res.status }); // hide secrets BEFORE cutting the text, so a secret cannot be split in half and escape
    }
    return { text, status: res.status };
  }
}

const looksHtml = (t) => /^\s*(<!doctype html|<html)/i.test(t);

/**
 * Fetches all pages (or just the first, for the test console). Returns { format, rows, raw (first page), status, pages, truncated, parseError }.
 * `lenient` returns the raw first page even if it can't be parsed (for the console) instead of throwing.
 */
export async function fetchRest(s, valueFor, { fetchImpl = fetch, firstPageOnly = false, lenient = false, redact: redactBase = (x) => x } = {}) {
  const pg = s.rest?.pagination ?? { type: 'none' };
  const maxPages = firstPageOnly ? 1 : Math.min(pg.maxPages ?? 100, 1000);
  const timeoutMs = (s.timeoutSeconds ?? 120) * 1000;
  const page = firstPage(s);
  const out = { format: undefined, rows: [], raw: undefined, status: undefined, pages: 0, truncated: false, parseError: undefined };
  let lastSig = null;
  const origin = new URL(s.endpoint).origin;
  // "Log in, get a token, then fetch" vendors: one login per refresh, reused for every page.
  const token = s.rest?.auth?.type === 'login' ? await login(s, valueFor, { fetchImpl, timeoutMs, redact: redactBase }) : undefined;
  const redact = (x) => redactBase(token && token.length >= 4 ? String(x).split(token).join('[hidden]') : String(x), token ? [token] : []); // the session token is a secret too
  /** Parse a reply; if it cannot be read, build the error from the REDACTED text so a secret is hidden before the message is cut short. */
  const parseSafe = (text) => {
    try { return parsePayload(text, { recordPath: s.response?.recordPath }); }
    catch (e) { if (!(e instanceof PayloadError)) throw e; try { parsePayload(redact(text), { recordPath: s.response?.recordPath }); } catch (e2) { if (e2 instanceof PayloadError) throw e2; } throw e; }
  };

  const filled = new URL(fillEndpoint(s, valueFor)); // the endpoint with the {placeholders} filled in: "next" links are resolved against it
  for (;;) {
    const res = await send(buildRequest(s, valueFor, { page, token }), { fetchImpl, timeoutMs, redact });
    out.pages++;
    if (out.pages === 1) { out.raw = redact(res.text); out.status = res.status; }
    let parsed;
    try {
      if (looksHtml(res.text)) throw new PayloadError('The vendor returned a web page instead of data (wrong URL, or a login screen). Check the endpoint and credentials.');
      parsed = parseSafe(res.text);
    } catch (e) {
      if (lenient && out.pages === 1 && e instanceof PayloadError) { out.parseError = redact(e.message); return out; }
      if (e instanceof PayloadError) throw new PayloadError(redact(e.message));
      throw e;
    }
    out.format ??= parsed.format;
    const n = parsed.rows.length;
    let more = false;

    if (pg.type === 'page' || pg.type === 'offset') {
      const sig = n ? `${n}|${JSON.stringify(parsed.rows[0])}|${JSON.stringify(parsed.rows[n - 1])}` : null;
      if (sig && sig === lastSig) { /* vendor ignored the page parameter: stop, drop the duplicate page */ break; }
      lastSig = sig;
      append(out.rows, parsed.rows);
      more = n > 0 && !(pg.size && n < pg.size);
      if (pg.type === 'page') page.number++; else page.offset += pg.size || n;
    } else if (pg.type === 'next') {
      append(out.rows, parsed.rows);
      let json;
      try { json = JSON.parse(res.text); } catch { throw new RestError('"Next link" pagination needs a JSON response'); }
      const v = dig(json, pg.nextPath ?? '');
      if (v !== undefined && v !== null && v !== '' && v !== false && n > 0) {
        more = true;
        if (pg.cursorParam) page.cursor = String(v);
        else {
          const next = new URL(String(v), page.followUrl ?? filled);
          if (next.origin !== origin) throw new RestError(`Pagination link points to another host (${next.host}); refusing to send credentials there`);
          page.followUrl = next.toString();
        }
      }
    } else {
      append(out.rows, parsed.rows);
    }

    if (!more) break;
    if (out.pages >= maxPages || out.rows.length >= MAX_ROWS) { out.truncated = !firstPageOnly; break; }
    if (pg.delayMs) await new Promise((r) => setTimeout(r, pg.delayMs));
  }
  return out;
}
