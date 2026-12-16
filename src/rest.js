// REST / plain-HTTP adapter: builds the request (auth, query, headers, body), follows pagination, parses each page.
import { parsePayload, PayloadError, dig } from './parse.js';

export class RestError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'RestError';
    Object.assign(this, extra);
  }
}

export const HEADER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,59}$/;
export const PARAM_RE = /^[\w.\-[\]]{1,60}$/;
export const BLOCKED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'proxy-authorization', 'cookie']);
const MASK = '********';
const MAX_ROWS = 1_000_000;
const append = (dst, src) => { for (const r of src) dst.push(r); }; // spreading into push() overflows the stack past ~100k rows

/** Every field that carries a secret (has an `env` variable): the places auto-setup can substitute alternates. */
export function restRefs(rest = {}) {
  const a = rest.auth ?? {};
  return [a.secret, a.user, a.pass, ...(rest.query ?? []), ...(rest.headers ?? []), ...(rest.body?.fields ?? [])].filter((r) => r?.env);
}

export const firstPage = (s) => ({ number: s.rest?.pagination?.start ?? 1, offset: 0, cursor: null, followUrl: null });

export function buildRequest(s, valueFor, { mask = false, page } = {}) {
  const r = s.rest ?? {};
  const val = (ref) => (mask && ref?.env ? MASK : valueFor(ref) ?? '');
  const url = new URL(page?.followUrl ?? s.endpoint);
  const headers = { Accept: '*/*' };
  for (const h of r.headers ?? []) headers[h.name] = val(h);
  const a = r.auth ?? { type: 'none' };
  if (a.type === 'bearer') headers.Authorization = `${a.prefix ?? 'Bearer '}${val(a.secret)}`;
  else if (a.type === 'header') headers[a.name] = `${a.prefix ?? ''}${val(a.secret)}`;
  else if (a.type === 'basic') headers.Authorization = mask ? `Basic ${MASK}` : `Basic ${Buffer.from(`${val(a.user)}:${val(a.pass)}`).toString('base64')}`;
  else if (a.type === 'query') url.searchParams.set(a.name, val(a.secret));

  const pg = r.pagination ?? { type: 'none' };
  if (!page?.followUrl) {
    for (const q of r.query ?? []) url.searchParams.append(q.name, val(q));
    if (page && pg.type !== 'none') {
      if (pg.type === 'page') url.searchParams.set(pg.param ?? 'page', String(page.number));
      if (pg.type === 'offset') url.searchParams.set(pg.param ?? 'offset', String(page.offset));
      if (pg.type === 'next' && pg.cursorParam && page.cursor) url.searchParams.set(pg.cursorParam, String(page.cursor));
      if (pg.sizeParam && pg.size) url.searchParams.set(pg.sizeParam, String(pg.size));
    }
  }
  let body;
  const method = r.method ?? 'GET';
  if (method === 'POST' && r.body?.type && r.body.type !== 'none') {
    const obj = Object.fromEntries((r.body.fields ?? []).map((f) => [f.name, val(f)]));
    if (r.body.type === 'json') { body = JSON.stringify(obj); headers['Content-Type'] = 'application/json'; }
    else { body = new URLSearchParams(obj).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  }
  return { url: url.toString(), method, headers, body };
}

export const previewRequest = (req) =>
  `${req.method} ${req.url}\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}${req.body ? `\n\n${req.body}` : ''}`;

async function send(req, { fetchImpl, timeoutMs }) {
  let { url } = req, method = req.method, body = req.body;
  for (let hops = 0; ; hops++) {
    let res;
    try {
      res = await fetchImpl(url, { method, headers: req.headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new RestError(`Could not reach ${new URL(url).host}: ${e.cause?.code || e.name === 'TimeoutError' ? (e.cause?.code ?? 'timed out') : e.message}`, { cause: e });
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
      throw new RestError(`HTTP ${res.status}${hint}: ${text.replace(/\s+/g, ' ').slice(0, 200)}`, { status: res.status });
    }
    return { text, status: res.status };
  }
}

const looksHtml = (t) => /^\s*(<!doctype html|<html)/i.test(t);

/**
 * Fetches all pages (or just the first, for the test console). Returns { format, rows, raw (first page), status, pages, truncated, parseError }.
 * `lenient` returns the raw first page even if it can't be parsed (for the console) instead of throwing.
 */
export async function fetchRest(s, valueFor, { fetchImpl = fetch, firstPageOnly = false, lenient = false } = {}) {
  const pg = s.rest?.pagination ?? { type: 'none' };
  const maxPages = firstPageOnly ? 1 : Math.min(pg.maxPages ?? 100, 1000);
  const timeoutMs = (s.timeoutSeconds ?? 120) * 1000;
  const page = firstPage(s);
  const out = { format: undefined, rows: [], raw: undefined, status: undefined, pages: 0, truncated: false, parseError: undefined };
  let lastSig = null;
  const origin = new URL(s.endpoint).origin;

  for (;;) {
    const res = await send(buildRequest(s, valueFor, { page }), { fetchImpl, timeoutMs });
    out.pages++;
    if (out.pages === 1) { out.raw = res.text; out.status = res.status; }
    let parsed;
    try {
      if (looksHtml(res.text)) throw new PayloadError('The vendor returned a web page instead of data (wrong URL, or a login screen). Check the endpoint and credentials.');
      parsed = parsePayload(res.text, { recordPath: s.response?.recordPath });
    } catch (e) {
      if (lenient && out.pages === 1 && e instanceof PayloadError) { out.parseError = e.message; return out; }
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
          const next = new URL(String(v), page.followUrl ?? s.endpoint);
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
