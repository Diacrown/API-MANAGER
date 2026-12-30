// Supplier registry + cached stock retrieval + management operations. One supplier = one folder under suppliers/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callSoap, inspectWsdl, buildEnvelope } from './soap.js';
import { parsePayload } from './parse.js';
import { suggestMapping, normName, PRICE_WORDS, CANONICAL_FIELDS } from './mapping.js';
import { writeEnvVar } from './envfile.js';
import { createChangeStore, diffItems } from './changes.js';
import { parseCsv, decodeText, CsvError } from './csv.js';
import { parseXlsx, isXlsx, isOldExcel } from './xlsx.js';
import { createFx, FxError } from './fx.js';
import { num, priceKind, r2 } from './money.js';
import { fetchRest, buildRequest, buildLoginRequest, previewRequest, restRefs, firstPage, HEADER_RE, PARAM_RE, BLOCKED_HEADERS } from './rest.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const ENV_RE = /^[A-Z][A-Z0-9_]{1,60}$/;
const NAME_RE = /^[A-Za-z_][\w.-]*$/;
// Names a vendor config may never point at: the hub's own settings, system variables and common cloud/tool credentials.
const RESERVED_ENV = new Set(['ALERT_WEBHOOK_URL', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'ADMIN_PASSWORD', 'DIACROWN_API_KEY', 'COOKIE_SECURE', 'ALLOWED_ORIGINS', 'HOST', 'PORT', 'PUBLIC_BASE_URL', 'TRUST_PROXY', 'DATA_DIR', 'SUPPLIERS_DIR', 'ENV_FILE', 'KEY_VAULT_SECRET', 'PATH', 'HOME', 'USER', 'USERNAME', 'SHELL', 'PWD', 'OLDPWD', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TERM', 'HOSTNAME', 'CI', 'DEBUG', 'NODE']);
const RESERVED_PREFIX = /^(NODE_|NPM_|AWS_|AZURE_|GOOGLE_|GCP_|GCLOUD_|GITHUB_|GH_|ANTHROPIC_|OPENAI_|SSH_|LD_|KUBE|DOCKER_|CLAUDE|HTTP_?PROXY|HTTPS_?PROXY|NO_PROXY|SSL_|SYSTEMROOT|WINDIR|PROGRAM|APPDATA|LOCALAPPDATA|USERPROFILE|COMPUTERNAME)/;
export const isReservedEnv = (n) => typeof n !== 'string' || RESERVED_ENV.has(n) || RESERVED_PREFIX.test(n); // anything that is not plain text is refused (an array would slip past the checks and coerce to a name later)
const STATUSES = ['unverified', 'live', 'paused', 'retired'];
const PROTOCOLS = ['soap-1.1', 'rest', 'upload']; // upload = no API: stock arrives as an Excel or CSV file uploaded in the console
const AUTH_TYPES = ['none', 'bearer', 'basic', 'header', 'query', 'login'];
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PAGING = ['none', 'page', 'offset', 'next'];

/** Every shape a secret can take when a vendor echoes it back: as typed, URL-encoded (several flavours), base64, JSON- or HTML-escaped. */
function secretForms(v) {
  const hex = (re, fn) => (x) => x.replace(re, fn);
  const pct = encodeURIComponent(v);
  const everyChar = [...Buffer.from(v)].map((b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).padStart(2, '0')}`)).join('');
  const b64 = Buffer.from(v).toString('base64');
  return [...new Set([
    v, pct, encodeURI(v), v.replace(/ /g, '+'),
    hex(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)(pct), // servers that also encode ! ' ( ) *
    hex(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())(pct), everyChar, hex(/%[0-9a-f]{2}/g, (m) => m.toUpperCase())(everyChar),
    b64, b64.replace(/=+$/, ''), Buffer.from(v).toString('base64url'),
    new URLSearchParams({ k: v }).toString().slice(2), new URLSearchParams({ k: v }).toString().slice(2).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()), // what a GET login puts in the URL
    JSON.stringify(v).slice(1, -1), v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
  ])].filter((x) => x.length >= 4);
}

export class HubError extends Error {
  constructor(message, code = 'error', status = 500) {
    super(message);
    this.name = 'HubError';
    this.code = code;
    this.status = status;
  }
}
const bad = (m) => { throw new HubError(m, 'invalid', 400); };

export const fieldsOf = (rows) => {
  const set = new Set();
  for (const r of rows.slice(0, 50)) for (const k of Object.keys(r)) set.add(k);
  return [...set];
};

export function createHub({
  suppliersDir = process.env.SUPPLIERS_DIR || path.join(ROOT, 'suppliers'),
  snapshotDir = path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'snapshots'),
  pricingFile = path.join(path.dirname(snapshotDir), 'pricing.json'),
  envFile = process.env.ENV_FILE || path.join(ROOT, '.env'),
  env = process.env,
  fetchImpl = globalThis.fetch,
  fxFetch = globalThis.fetch, // the currency-rate service; separate from fetchImpl, which is for vendors
  now = () => Date.now(),
} = {}) {
  const memo = new Map();
  const mappedMemo = new Map();
  const inflight = new Map();
  const changes = createChangeStore({ dir: path.join(path.dirname(snapshotDir), 'changes'), now });
  let pricingMemo = null;
  const events = [];
  const log = (e) => { events.unshift({ ts: new Date(now()).toISOString(), ...e }); events.length = Math.min(events.length, 300); };
  const fx = createFx({ file: path.join(path.dirname(snapshotDir), 'fx.json'), now, fetchImpl: fxFetch, log });
  const asHubError = (e) => (e instanceof FxError ? new HubError(e.message, e.code, e.status) : e);

  // ---------- registry ----------
  let problems = [];
  function load() {
    const out = new Map(), broken = [];
    for (const d of fs.readdirSync(suppliersDir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('_')) continue;
      const file = path.join(suppliersDir, d.name, 'supplier.json');
      if (!fs.existsSync(file)) continue;
      try {
        const s = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (s.id !== d.name) throw new Error(`"id" is "${s.id}" but the folder is "${d.name}" - they must match`);
        for (const k of s.protocol === 'upload' ? ['name', 'protocol'] : ['name', 'protocol', 'endpoint']) if (!s[k]) throw new Error(`missing "${k}"`);
        if (s.protocol === 'rest') s.rest ??= {};
        else if (s.protocol !== 'upload') { s.params ??= []; s.soap ??= {}; }
        out.set(s.id, s);
      } catch (e) { broken.push({ id: d.name, error: `suppliers/${d.name}/supplier.json: ${e.message}` }); } // skip it, keep every healthy vendor working
    }
    problems = broken;
    return out;
  }
  const get = (id) => {
    const s = ID_RE.test(id) ? load().get(id) : null;
    if (!s) throw new HubError(`Unknown supplier "${id}"`, 'unknown_supplier', 404);
    return s;
  };
  const dirOf = (id) => path.join(suppliersDir, id);
  // Every change to a vendor's settings keeps the previous version (last 30), so a wrong edit can be undone from the console.
  const historyDir = (id) => path.join(path.dirname(snapshotDir), 'history', id);
  const HIST_RE = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.json$/;
  const saveConfig = (s) => {
    const file = path.join(dirOf(s.id), 'supplier.json'), next = JSON.stringify(s, null, 2) + '\n';
    try {
      const prev = fs.readFileSync(file, 'utf8');
      if (prev !== next) {
        const dir = historyDir(s.id);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(dir, `${new Date(now()).toISOString().replace(/[:.]/g, '-')}.json`), prev, { mode: 0o600 });
        const all = fs.readdirSync(dir).filter((f) => HIST_RE.test(f)).sort();
        for (const old of all.slice(0, Math.max(0, all.length - 30))) fs.rmSync(path.join(dir, old), { force: true });
      }
    } catch { /* first save, or history not writable: the save itself must still happen */ }
    fs.writeFileSync(file, next);
    mappedMemo.delete(s.id);
  };
  function historyList(id) {
    get(id);
    try { return fs.readdirSync(historyDir(id)).filter((f) => HIST_RE.test(f)).sort().reverse().map((f) => ({ at: f.replace(/\.json$/, ''), when: f.slice(0, 10) + ' ' + f.slice(11, 19).replace(/-/g, ':') + ' UTC' })); } catch { return []; }
  }
  function historyRestore(id, at) {
    const cur = get(id);
    if (typeof at !== 'string' || !HIST_RE.test(`${at}.json`)) bad('Choose a version from the list');
    let old;
    try { old = JSON.parse(fs.readFileSync(path.join(historyDir(id), `${at}.json`), 'utf8')); } catch { throw new HubError('That version is no longer available', 'not_found', 404); }
    if (old?.id !== id || old?.protocol !== cur.protocol) bad('That version belongs to a different vendor setup and cannot be restored');
    old.status = cur.status; // a restore changes settings, never whether the vendor is live (an old version could re-enable a vendor you paused on purpose)
    saveConfig(old); // the version being replaced is kept too, so a restore can itself be undone
    log({ kind: 'admin', vendor: id, detail: `settings restored to the version of ${at} (status unchanged)` });
    return summary(get(id));
  }

  /** Every secret-bearing field of a vendor (same { env, envAlt } shape for SOAP params and REST auth/query/header/body fields). */
  const refsOf = (s) => (s.protocol === 'rest' ? restRefs(s.rest) : (s.params ?? []).filter((p) => p.env));
  const envVal = (n) => (isReservedEnv(n) ? undefined : env[n]);
  const credentialNames = (s) => [...new Set(refsOf(s).flatMap((r) => [r.env, ...(r.envAlt ?? [])]).filter(Boolean))];
  const credentialStatus = (s) => credentialNames(s).map((n) => ({ env: n, set: Boolean(envVal(n)), primary: refsOf(s).some((r) => r.env === n) }));
  /** override: Map(ref -> value) used by auto-setup to try alternates without touching saved settings. */
  const mkValueFor = (override) => (ref) => (override?.has(ref) ? override.get(ref) : ref.env ? envVal(ref.env) : ref.value);
  /** Remove any secret value of this vendor from a message before it is logged, shown or returned. */
  const scrub = (s, text, extra = []) => {
    let out = String(text ?? '');
    const secrets = [...credentialNames(s).map(envVal), ...(extra ?? [])].filter((v) => typeof v === 'string' && v.length >= 4);
    const forms = new Set();
    for (const v of secrets) for (const f of secretForms(v)) forms.add(f);
    for (const form of [...forms].sort((a, b) => b.length - a.length)) out = out.split(form).join('[hidden]'); // longest first, so a secret that contains another is not left half-hidden
    return out;
  };
  function assertCreds(s, vf) {
    const missing = [...new Set(refsOf(s).filter((r) => !vf(r)).map((r) => r.env))];
    if (missing.length) throw new HubError(`Missing credentials: set ${missing.join(', ')}`, 'missing_credentials', 500);
  }

  const summary = (s) => {
    const snap = readSnapshot(s.id);
    return {
      id: s.id, name: s.name, status: s.status, protocol: s.protocol, endpoint: s.endpoint,
      https: s.protocol === 'upload' || /^https:/i.test(s.endpoint) && (s.rest?.auth?.type !== 'login' || /^https:/i.test(String(s.rest.auth.url))), cacheTtlSeconds: s.cache?.ttlSeconds ?? 900,
      schedule: s.schedule ?? null, rateLimitSeconds: s.rateLimit?.minIntervalSeconds ?? null, credentials: credentialStatus(s), docs: `suppliers/${s.id}/API.md`, markup: effectiveMarkup(s), currency: vendorCurrency(s), setup: s.setup ?? [],
      lastFetch: snap ? { at: snap.fetchedAt, count: snap.count, format: snap.format, pages: snap.pages ?? 1, truncated: Boolean(snap.truncated) } : null,
    };
  };
  const list = () => [...load().values()].map(summary);
  const getProblems = () => problems;

  // ---------- validation of edits ----------
  const envName = (e, label) => { if (typeof e !== 'string' || !ENV_RE.test(e) || isReservedEnv(e)) bad(`${label}: env var must be UPPER_SNAKE_CASE text and not a reserved/system name`); return e; };
  function cleanRef(p, { named = true, label = 'field' } = {}) {
    if (!p || typeof p !== 'object') bad(`${label} is missing`);
    const r = {};
    if (named) {
      if (typeof p.name !== 'string' || !PARAM_RE.test(p.name.trim())) bad(`${label}: name is required (letters, digits, _ . - [ ] up to 60 characters)`);
      r.name = p.name.trim();
    }
    if (p.env) {
      r.env = envName(p.env, label);
      if (p.envAlt !== undefined && p.envAlt !== null) { if (!Array.isArray(p.envAlt)) bad(`${label}: alternates must be a list`); r.envAlt = p.envAlt.slice(0, 4).map((e) => envName(e, label)); if (!r.envAlt.length) delete r.envAlt; }
    } else {
      if (typeof p.value !== 'string' || p.value.length > 500) bad(`${label}: needs a secret env var or a fixed value`);
      r.value = p.value;
    }
    return r;
  }
  const headerName = (n, label) => { if (!HEADER_RE.test(n ?? '') || BLOCKED_HEADERS.has(n.toLowerCase())) bad(`${label}: "${n}" is not an allowed header name`); return n; };
  const int = (v, lo, hi, label) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) bad(`${label} must be a whole number from ${lo} to ${hi}`); return n; };
  const safeName = (n, label) => { if (String(n).split('.').some((k) => UNSAFE_KEYS.has(k))) bad(`${label}: "${n}" is not an allowed name`); return n; };
  /** Optional fixed JSON that the secret/paging fields are merged into, e.g. {"data":{}} for vendors that wrap everything in "data". */
  function cleanTemplate(t, label) {
    if (t === null) return undefined;
    if (typeof t !== 'object' || Array.isArray(t)) bad(`${label}: fixed JSON must be an object such as {"data":{}}`);
    const walk = (o) => { for (const [k, v] of Object.entries(o)) { if (UNSAFE_KEYS.has(k)) bad(`${label}: "${k}" is not an allowed key`); if (v && typeof v === 'object') walk(v); } };
    walk(t);
    if (JSON.stringify(t).length > 2000) bad(`${label}: fixed JSON is too long (max 2000 characters)`);
    return JSON.parse(JSON.stringify(t));
  }
  function validateRest(r, base = {}) {
    if (typeof r !== 'object' || !r) bad('"rest" must be an object');
    const o = { ...base };
    if (r.method !== undefined) { if (!['GET', 'POST'].includes(r.method)) bad('Method must be GET or POST'); o.method = r.method; }
    if (r.auth !== undefined) {
      const a = r.auth ?? {}, type = a.type ?? 'none';
      if (!AUTH_TYPES.includes(type)) bad(`Auth type must be one of ${AUTH_TYPES.join(', ')}`);
      const out = { type };
      const prefix = () => { const v = a.prefix; if (v === undefined) return undefined; if (typeof v !== 'string' || v.length > 30 || /[\r\n]/.test(v)) bad('Auth prefix must be short plain text'); return v; };
      if (type === 'bearer') { out.secret = cleanRef(a.secret, { named: false, label: 'Token' }); out.prefix = prefix() ?? 'Bearer '; }
      if (type === 'header') { out.name = headerName(a.name, 'Auth header'); out.secret = cleanRef(a.secret, { named: false, label: 'Key' }); out.prefix = prefix() ?? ''; }
      if (type === 'query') { if (!PARAM_RE.test(a.name ?? '')) bad('Auth query parameter name is invalid'); out.name = a.name; out.secret = cleanRef(a.secret, { named: false, label: 'Key' }); }
      if (type === 'basic') { out.user = cleanRef(a.user, { named: false, label: 'Username' }); out.pass = cleanRef(a.pass, { named: false, label: 'Password' }); }
      if (type === 'login') { // "log in first, get a token, then fetch with it"
        let u; try { u = new URL(a.url); } catch { bad('Login URL is not a valid URL'); }
        if (!/^https?:$/.test(u.protocol)) bad('Login URL must be http or https');
        out.url = String(a.url).trim();
        out.bodyType = ['form', 'header', 'query'].includes(a.bodyType) ? a.bodyType : 'json'; // header / query = a GET login with the key in a request header or the URL
        if (!Array.isArray(a.fields) || !a.fields.length || a.fields.length > 6) bad('Login needs 1-6 fields (for example userName and password)');
        out.fields = a.fields.map((x, i) => { const c = cleanRef(x, { label: `login field #${i + 1}` }); safeName(c.name, `login field #${i + 1}`); if (out.bodyType === 'header') headerName(c.name, `login field #${i + 1}`); return c; });
        const tpl = a.template !== undefined ? cleanTemplate(a.template, 'Login') : (base.auth?.type === 'login' ? base.auth.template : undefined);
        if (tpl) out.template = tpl;
        const tp = typeof a.tokenPath === 'string' ? a.tokenPath.trim() : '';
        if (tp.length > 100) bad('Token path is too long');
        out.tokenPath = tp || 'data.token';
        out.headerName = a.headerName ? headerName(a.headerName, 'Token header') : 'Authorization';
        out.prefix = prefix() ?? 'Bearer ';
      }
      o.auth = out;
    }
    for (const k of ['query', 'headers']) {
      if (r[k] === undefined) continue;
      if (!Array.isArray(r[k]) || r[k].length > 20) bad(`"${k}" must be a list (max 20)`);
      o[k] = r[k].map((x, i) => { const c = cleanRef(x, { label: `${k} #${i + 1}` }); if (k === 'headers') headerName(c.name, 'Header'); return c; });
    }
    if (r.pathParams !== undefined) {
      if (!Array.isArray(r.pathParams) || r.pathParams.length > 6) bad('"pathParams" must be a list (max 6)');
      o.pathParams = r.pathParams.map((x, i) => {
        const c = cleanRef(x, { label: `path credential #${i + 1}` });
        if (!/^[A-Za-z]\w{0,30}$/.test(c.name)) bad(`path credential #${i + 1}: name must be letters/digits/_ and match the {name} in the endpoint`);
        return c;
      });
    }
    if (r.body !== undefined) {
      const type = r.body?.type ?? 'none';
      if (!['none', 'json', 'form'].includes(type)) bad('Body type must be none, json or form');
      const fields = r.body?.fields ?? [];
      if (!Array.isArray(fields) || fields.length > 30) bad('Body fields must be a list (max 30)');
      const tpl = r.body?.template !== undefined ? cleanTemplate(r.body.template, 'Body') : base.body?.template;
      o.body = { type, fields: fields.map((x, i) => { const c = cleanRef(x, { label: `body field #${i + 1}` }); safeName(c.name, `body field #${i + 1}`); return c; }), ...(tpl ? { template: tpl } : {}) };
    }
    if (r.pagination !== undefined) {
      const p = r.pagination ?? {}, type = p.type ?? 'none';
      if (!PAGING.includes(type)) bad(`Pagination type must be one of ${PAGING.join(', ')}`);
      const out = { type };
      if (type !== 'none') {
        out.in = p.in === 'body' ? 'body' : 'query'; // where the page/limit numbers go: the URL (default) or the JSON body
        if (out.in === 'body' && type === 'next' && !p.cursorParam) bad('Sending the next-page value in the body needs a cursor parameter name');
        out.maxPages = p.maxPages === undefined ? 100 : int(p.maxPages, 1, 1000, 'Max pages');
        out.delayMs = p.delayMs === undefined ? 0 : int(p.delayMs, 0, 5000, 'Delay between pages');
        if (p.size !== undefined && p.size !== '' && p.size !== null) out.size = int(p.size, 1, 10000, 'Page size');
        if (p.sizeParam) { if (!PARAM_RE.test(p.sizeParam)) bad('Page-size parameter name is invalid'); out.sizeParam = safeName(p.sizeParam, 'Page-size parameter'); }
      }
      if (type === 'page') { out.param = PARAM_RE.test(p.param ?? 'page') ? safeName(p.param || 'page', 'Page parameter') : bad('Page parameter name is invalid'); out.start = p.start === undefined ? 1 : int(p.start, 0, 1_000_000, 'First page number'); }
      if (type === 'offset') out.param = PARAM_RE.test(p.param ?? 'offset') ? safeName(p.param || 'offset', 'Offset parameter') : bad('Offset parameter name is invalid');
      if (type === 'next') {
        if (typeof p.nextPath !== 'string' || !p.nextPath.trim() || p.nextPath.length > 200) bad('Next-link pagination needs the JSON path of the next link/cursor, e.g. meta.next');
        out.nextPath = p.nextPath.trim();
        if (p.cursorParam) { if (!PARAM_RE.test(p.cursorParam)) bad('Cursor parameter name is invalid'); out.cursorParam = p.cursorParam; }
      }
      o.pagination = out;
    }
    return o;
  }

  function validate(cfg, base) {
    if (typeof cfg !== 'object' || !cfg) bad('Body must be an object');
    const o = { ...base };
    const str = (obj, k, max = 300) => {
      if (obj[k] === undefined) return undefined;
      if (typeof obj[k] !== 'string' || obj[k].length > max) bad(`"${k}" must be text (max ${max} characters)`);
      return obj[k].trim();
    };
    const url = (v, k) => { if (v) { let u; try { u = new URL(v); } catch { bad(`"${k}" is not a valid URL`); } if (!/^https?:$/.test(u.protocol)) bad(`"${k}" must be http or https`); } };
    for (const k of ['name', 'endpoint', 'wsdl']) { const v = str(cfg, k); if (v !== undefined) { if ((k === 'name' || k === 'endpoint') && !v) bad(`"${k}" is required`); if (k !== 'name') url(v, k); o[k] = v; } }
    if (cfg.status !== undefined) { if (!STATUSES.includes(cfg.status)) bad(`"status" must be one of ${STATUSES.join(', ')}`); o.status = cfg.status; }
    if (cfg.soap !== undefined) {
      const soap = { ...(base.soap ?? {}) };
      for (const k of ['namespace', 'operation', 'soapAction', 'resultElement', 'pingOperation']) { const v = str(cfg.soap, k); if (v !== undefined) soap[k] = v; }
      if (soap.operation && !NAME_RE.test(soap.operation)) bad('SOAP operation name is not a valid XML name');
      if (soap.pingOperation && !NAME_RE.test(soap.pingOperation)) bad('Ping operation name is not a valid XML name');
      o.soap = soap;
    }
    if (cfg.params !== undefined) {
      if (!Array.isArray(cfg.params) || cfg.params.length > 30) bad('"params" must be a list (max 30)');
      o.params = cfg.params.map((p) => {
        if (!NAME_RE.test(p?.name ?? '')) bad(`Parameter name "${p?.name}" is not a valid XML name`);
        const r = { name: p.name };
        if (p.env) r.env = envName(p.env, `Parameter "${p.name}"`);
        if (p.envAlt !== undefined && p.envAlt !== null) { if (!Array.isArray(p.envAlt)) bad(`Parameter "${p.name}": alternates must be a list`); const alts = p.envAlt.slice(0, 4).map((e) => envName(e, `Parameter "${p.name}"`)); if (alts.length) r.envAlt = alts; }
        if (p.value !== undefined && !p.env) r.value = String(p.value);
        if (!r.env && r.value === undefined) bad(`Parameter "${p.name}" needs an env var (secret) or a fixed value`);
        return r;
      });
    }
    if (cfg.rest !== undefined) o.rest = validateRest(cfg.rest, base.rest ?? {});
    if (cfg.cache?.ttlSeconds !== undefined) { const n = Number(cfg.cache.ttlSeconds); if (!Number.isInteger(n) || n < 0 || n > 86400) bad('Cache TTL must be 0-86400 seconds'); o.cache = { ...(base.cache ?? {}), ttlSeconds: n }; }
    if (cfg.rateLimit !== undefined) { // vendors that allow only one request every N seconds
      const m = cfg.rateLimit?.minIntervalSeconds;
      if (m === null || m === undefined || m === '' || Number(m) === 0) delete o.rateLimit;
      else { const n = Number(m); if (!Number.isInteger(n) || n < 1 || n > 86400) bad('Minimum seconds between requests must be 1-86400 (leave empty for no limit)'); o.rateLimit = { minIntervalSeconds: n }; }
    }
    if (cfg.schedule !== undefined) { // background refresh: keep this vendor's stock fresh without anyone asking for it
      const m = cfg.schedule?.everyMinutes;
      if (m === null || m === undefined || m === '' || Number(m) === 0) delete o.schedule;
      else { const n = Number(m); if (!Number.isInteger(n) || n < 5 || n > 1440) bad('Automatic refresh must be every 5 to 1440 minutes (leave empty to switch it off)'); o.schedule = { everyMinutes: n }; }
    }
    if (o.protocol === 'rest') {
      const ph = [...String(o.endpoint ?? '').matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      const have = (o.rest?.pathParams ?? []).map((x) => x.name);
      for (const n of ph) if (!have.includes(n)) bad(`The endpoint contains {${n}} but there is no path credential named "${n}" - add it under "Credentials in the URL path"`);
      if (ph.length && !/^https?:\/\/[^/{}?#]+\//i.test(o.endpoint)) bad('{placeholders} may only be used in the path (after the host name)');
      if (o.rest?.pagination?.in === 'body' && o.rest.pagination.type !== 'none' && !(o.rest.method === 'POST' && ['json', 'form'].includes(o.rest.body?.type))) bad('Page numbers can only go in the body of a POST request that has a JSON or form body - set the method and body, or send them in the URL instead');
    }
    if (cfg.pricing !== undefined) { const pr = cleanPricing(cfg.pricing, base.pricing); if (pr) o.pricing = pr; else delete o.pricing; }
    if (cfg.currency !== undefined) { // the currency this vendor's prices are quoted in (converted to US dollars before the markup is added)
      const c = String(cfg.currency ?? '').trim().toUpperCase();
      if (c === '' || c === 'USD') delete o.currency;
      else if (/^[A-Z]{3}$/.test(c)) o.currency = c;
      else bad('The currency must be a three-letter code such as USD, INR or EUR');
    }
    if (cfg.timeoutSeconds !== undefined) { const n = Number(cfg.timeoutSeconds); if (!Number.isInteger(n) || n < 5 || n > 600) bad('Timeout must be 5-600 seconds'); o.timeoutSeconds = n; }
    if (cfg.response !== undefined) { const rp = cfg.response.recordPath; if (rp != null && (typeof rp !== 'string' || rp.length > 200)) bad('"recordPath" must be text'); o.response = { recordPath: rp || null }; }
    if (cfg.fieldMap !== undefined) {
      const fm = {};
      for (const [from, to] of Object.entries(cfg.fieldMap ?? {})) {
        if (typeof to !== 'string' || !/^[\w.-]{1,60}$/.test(to)) bad(`Target name for "${from}" must be letters/digits/_ . - only`);
        if (to !== from) fm[from] = to;
      }
      o.fieldMap = fm;
    }
    if (cfg.setup !== undefined) { // the vendor's step-by-step setup checklist shown in the console (plain text only, never credentials)
      if (!Array.isArray(cfg.setup) || cfg.setup.length > 15) bad('"setup" must be a list of at most 15 steps');
      o.setup = cfg.setup.map((x, i) => {
        const step = typeof x === 'string' ? { text: x } : x;
        if (!step || typeof step.text !== 'string' || !step.text.trim() || step.text.length > 500) bad(`Setup step #${i + 1} needs text of up to 500 characters`);
        if (step.check !== undefined && !['credentials', 'live'].includes(step.check)) bad(`Setup step #${i + 1}: check must be "credentials" or "live"`);
        return step.check ? { text: step.text.trim(), check: step.check } : { text: step.text.trim() };
      });
    }
    if (cfg.notes !== undefined) { if (!Array.isArray(cfg.notes) || cfg.notes.some((n) => typeof n !== 'string')) bad('"notes" must be a list of text'); o.notes = cfg.notes.slice(0, 30); }
    return o;
  }

  function create(cfg) {
    if (!ID_RE.test(cfg?.id ?? '')) bad('Vendor id must be 2-41 characters: lower-case letters, digits, hyphens');
    if (['constructor', 'prototype', 'hasownproperty', 'tostring', 'valueof', 'isprototypeof'].includes(cfg.id)) bad('That vendor id is reserved - choose another');
    if (fs.existsSync(dirOf(cfg.id))) throw new HubError(`Vendor "${cfg.id}" already exists`, 'exists', 409);
    const protocol = cfg.protocol ?? 'soap-1.1';
    if (!PROTOCOLS.includes(protocol)) bad(`Protocol must be one of ${PROTOCOLS.join(', ')}`);
    const PFX = (/^\d/.test(cfg.id) ? 'V_' : '') + cfg.id.toUpperCase().replace(/-/g, '_');
    const base = { id: cfg.id, name: cfg.id, status: 'unverified', protocol, endpoint: '', response: { recordPath: null }, fieldMap: {}, cache: { ttlSeconds: 900 }, timeoutSeconds: 120, notes: [] };
    if (protocol === 'upload') {
      base.setup = [{ text: 'On the Overview tab, choose this vendor\'s stock file (Excel .xlsx or CSV) and click Upload.' }, { text: 'Open the Field mapping tab, check the fields and choose the price column. Save the mapping.' }, { text: 'Set the status to Live on the Overview tab once the stock looks right.' }, { text: 'Set a markup on the Pricing page when the mapping is final.' }, { text: 'Each time the vendor sends a new file, upload it again: the stock is replaced and the changes (new / sold / repriced) are recorded.' }];
    } else if (protocol === 'soap-1.1') {
      Object.assign(base, { wsdl: '', soap: { namespace: 'http://tempuri.org/', operation: 'GetStock', soapAction: '', resultElement: '' },
        params: [{ name: 'username', env: `${PFX}_USERNAME` }, { name: 'password', env: `${PFX}_PASSWORD` }] });
    } else {
      base.rest = { method: 'GET', auth: { type: 'none' }, query: [], headers: [], body: { type: 'none', fields: [] }, pagination: { type: 'none' } };
      if (cfg.rest?.auth) { // default the secret variable names so the form only needs the auth type
        const a = { ...cfg.rest.auth };
        if (['bearer', 'header', 'query'].includes(a.type) && !a.secret) a.secret = { env: `${PFX}_${a.type === 'bearer' ? 'TOKEN' : 'API_KEY'}` };
        if (a.type === 'basic') { a.user ??= { env: `${PFX}_USERNAME` }; a.pass ??= { env: `${PFX}_PASSWORD` }; }
        if (a.type === 'login') a.fields ??= [{ name: 'userName', env: `${PFX}_USERNAME` }, { name: 'password', env: `${PFX}_PASSWORD` }];
        cfg = { ...cfg, rest: { ...cfg.rest, auth: a } };
      }
    }
    if (protocol === 'rest') { // an endpoint like .../GetInventory/{username}/{password} gets its credential slots automatically
      const ph = [...new Set([...String(cfg.endpoint ?? '').matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
      if (ph.length && !cfg.rest?.pathParams) cfg = { ...cfg, rest: { ...(cfg.rest ?? {}), pathParams: ph.map((n) => ({ name: n, env: `${PFX}_${n.toUpperCase()}` })) } };
    }
    const s = validate(cfg, base);
    if (!s.endpoint && protocol !== 'upload') bad('"endpoint" is required');
    if (protocol === 'soap-1.1') {
      if (!s.soap.soapAction) s.soap.soapAction = `${s.soap.namespace.replace(/\/?$/, '/')}${s.soap.operation}`;
      if (!s.soap.resultElement) s.soap.resultElement = `${s.soap.operation}Result`;
    }
    fs.mkdirSync(path.join(dirOf(s.id), 'source'), { recursive: true });
    saveConfig(s);
    const how = protocol === 'upload'
      ? `## How stock arrives\n\nNo API: the vendor sends a stock file (Excel or CSV). It is uploaded in the admin console (Overview tab) and replaces the previous list.\n\n## Response format\n\n`
      : protocol === 'rest'
      ? `## Request

- Method: \`${s.rest.method}\`
- Auth: ${s.rest.auth.type}
- Pagination: ${s.rest.pagination.type}

## Response format

`
      : `## Operations

## Response format

`;
    const day = new Date(now()).toISOString().slice(0, 10);
    const head = `# ${s.name} – Stock API\n\n| | |\n|---|---|\n| Supplier id | \`${s.id}\` |\n| Endpoint | \`${s.endpoint}\` |\n| Protocol | ${s.protocol} |\n| Credentials live in | \`.env\` (never in this file) |\n\n`;
    fs.writeFileSync(path.join(dirOf(s.id), 'API.md'), `${head}${how}## Errors & limits\n\n## Open questions\n\n## Change log\n- ${day} – vendor added\n`);
    log({ kind: 'admin', vendor: s.id, detail: `vendor created (${protocol})` });
    return summary(s);
  }

  function update(id, patch) {
    const s = validate(patch, get(id));
    saveConfig(s);
    log({ kind: 'admin', vendor: id, detail: `config updated (${Object.keys(patch).join(', ')})` });
    return summary(s);
  }

  function archive(id) {
    get(id);
    const dest = path.join(suppliersDir, '_archive');
    fs.mkdirSync(dest, { recursive: true });
    const archived = path.join(dest, `${id}-${now()}`);
    fs.renameSync(dirOf(id), archived);
    try { fs.renameSync(historyDir(id), path.join(archived, 'settings-history')); } catch { /* none */ } // a new vendor with the same id must not inherit it
    memo.delete(id); mappedMemo.delete(id);
    try { fs.rmSync(snapFile(id)); } catch {}
    log({ kind: 'admin', vendor: id, detail: 'vendor archived' });
  }

  const readDocs = (id) => { get(id); try { return fs.readFileSync(path.join(dirOf(id), 'API.md'), 'utf8'); } catch { return ''; } };
  function saveDocs(id, text) {
    get(id);
    if (typeof text !== 'string' || text.length > 200_000) bad('Docs must be text under 200 KB');
    fs.writeFileSync(path.join(dirOf(id), 'API.md'), text);
    log({ kind: 'admin', vendor: id, detail: 'API.md edited' });
  }

  function setCredential(id, name, value) {
    const s = get(id);
    if (!credentialNames(s).includes(name) || isReservedEnv(name)) bad(`"${name}" is not a credential of ${id}`);
    if (typeof value !== 'string' || !value || value.length > 500) bad('Value must be 1-500 characters');
    if (envFile) writeEnvVar(envFile, name, value);
    env[name] = value;
    log({ kind: 'admin', vendor: id, detail: `credential ${name} updated` });
  }

  // ---------- protocol plumbing ----------
  const opInfo = (s, op) => {
    const ns = (s.soap.namespace || 'http://tempuri.org/').replace(/\/?$/, '/');
    if (op === s.soap.operation) return { soapAction: s.soap.soapAction || `${ns}${op}`, resultElement: s.soap.resultElement || `${op}Result` };
    return { soapAction: `${ns}${op}`, resultElement: `${op}Result` };
  };
  function paramValues(s, override) {
    const vf = mkValueFor(override);
    assertCreds(s, vf);
    return s.params.map((p) => ({ name: p.name, value: vf(p) ?? '' }));
  }
  function callOp(s, operation, params) {
    const { soapAction, resultElement } = opInfo(s, operation);
    return callSoap({ endpoint: s.endpoint, namespace: s.soap.namespace, operation, soapAction, resultElement, params, timeoutMs: (s.timeoutSeconds ?? 120) * 1000, fetchImpl });
  }
  const unsupported = (s) => new HubError(`Protocol "${s.protocol}" has no adapter`, 'unsupported_protocol', 501);

  /** Vendors that allow only one request per N seconds: refuse early (serving cached data) instead of getting blocked by the vendor. */
  const lastCall = new Map();
  function rateGate(s) {
    const min = s.rateLimit?.minIntervalSeconds;
    if (!min) return;
    const snapAt = Date.parse(readSnapshot(s.id)?.fetchedAt ?? '') || 0;
    const wait = Math.ceil((Math.max(lastCall.get(s.id) ?? 0, snapAt) + min * 1000 - now()) / 1000);
    if (wait > 0) throw new HubError(`${s.name} allows only one request every ${min >= 120 ? `${Math.round(min / 60)} minutes` : `${min} seconds`}. Try again in ${wait} seconds${readSnapshot(s.id) ? '; the saved data keeps being served meanwhile' : ''}.`, 'rate_limited', 429);
  }
  /** Runs one vendor request under the gate. The attempt counts as used - unless it never reached the vendor (no connection), so fixing a typo in the URL does not cost a 5-minute wait. */
  async function gated(s, fn) {
    if (!s.rateLimit?.minIntervalSeconds) return fn();
    rateGate(s);
    const prev = lastCall.get(s.id);
    lastCall.set(s.id, now());
    try { return await fn(); }
    catch (e) { if (e?.unreached) { if (prev === undefined) lastCall.delete(s.id); else lastCall.set(s.id, prev); } throw e; }
  }
  /** Hides this vendor's secrets - including any alternates being tried right now - in text that will be logged or shown. */
  const redactor = (s, vf) => (text, extra = []) => scrub(s, text, [...refsOf(s).map((r) => vf(r)), ...extra]);

  /** One entry point for "get me this vendor's rows", whatever the protocol. -> { format, rows, raw, pages, truncated } */
  async function acquire(s, override) {
    try { return await acquireRaw(s, override); }
    catch (e) { e.message = scrub(s, e.message, override ? [...override.values()] : []); throw e; }
  }
  async function acquireRaw(s, override) {
    if (s.protocol === 'rest') {
      const vf = mkValueFor(override);
      assertCreds(s, vf);
      return gated(s, () => fetchRest(s, vf, { fetchImpl, redact: redactor(s, vf) }));
    }
    if (s.protocol === 'soap-1.1') {
      const result = await gated(s, () => callOp(s, s.soap.operation, paramValues(s, override)));
      const p = parsePayload(result, { recordPath: s.response?.recordPath });
      return { format: p.format, rows: p.rows, raw: result, pages: 1, truncated: false };
    }
    if (s.protocol === 'upload') throw new HubError(`${s.name} has no API - upload its stock file on the Overview tab`, 'upload_only', 400);
    throw unsupported(s);
  }

  async function fetchRaw(id) {
    const s = get(id);
    try { return await fetchRawInner(s); } catch (e) { e.message = scrub(s, e.message); throw e; }
  }
  async function fetchRawInner(s) {
    if (s.protocol === 'rest') {
      const vf = mkValueFor();
      assertCreds(s, vf);
      return (await gated(s, () => fetchRest(s, vf, { fetchImpl, firstPageOnly: true, lenient: true, redact: redactor(s, vf) }))).raw;
    }
    if (s.protocol === 'soap-1.1') return gated(s, () => callOp(s, s.soap.operation, paramValues(s)));
    throw unsupported(s);
  }

  async function inspect(id) {
    const s = get(id);
    if (s.protocol !== 'soap-1.1') throw new HubError('WSDL inspection only applies to SOAP vendors', 'not_applicable', 400);
    if (!s.wsdl) throw new HubError(`${id} has no "wsdl" URL configured`, 'no_wsdl', 400);
    return inspectWsdl({ wsdlUrl: s.wsdl, operation: s.soap.operation, fetchImpl });
  }

  // ---------- snapshots / stock ----------
  const snapFile = (id) => path.join(snapshotDir, `${id}.json`);
  function readSnapshot(id) {
    const m = memo.get(id);
    if (m) return m;
    try { const snap = JSON.parse(fs.readFileSync(snapFile(id), 'utf8')); memo.set(id, snap); return snap; } catch { return null; }
  }
  function writeSnapshot(id, snap) {
    fs.mkdirSync(snapshotDir, { recursive: true });
    const tmp = `${snapFile(id)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snap));
    fs.renameSync(tmp, snapFile(id));
    memo.set(id, snap);
    mappedMemo.delete(id);
  }
  function applyFieldMap(rows, map = {}, fields = [], dropRefused = null) {
    // Column renames are worked out ALL AT ONCE, then applied to each ORIGINAL row, so the order of the entries never matters
    // (swaps a -> b with b -> a, and chains a -> b with b -> c, both work).
    // A rename is refused when its target is already a column the vendor has and that column is not itself being moved away by a rename that survives,
    // or when two columns want the same name. Refusing one rename can free or block others, so this repeats until nothing changes.
    let kept = Object.entries(map).filter(([from, to]) => from !== to);
    if (!kept.length) return rows;
    const have = new Set(fields), targets = new Set(kept.map(([, to]) => to));
    for (const r of rows) { for (const to of targets) if (!have.has(to) && to in r) have.add(to); } // a column that exists only in later rows still counts
    const refused = [];
    for (let again = true; again;) {
      const moving = new Set(kept.map(([from]) => from)), used = new Set(), next = [];
      for (const e of kept) {
        const [from, to] = e;
        if ((have.has(to) && !moving.has(to)) || used.has(to)) { if (dropRefused?.has(to)) refused.push(from); continue; }
        used.add(to); next.push(e);
      }
      again = next.length !== kept.length; kept = next;
    }
    if (!kept.length && !refused.length) return rows;
    const gone = [...kept.map(([from]) => from), ...refused];
    return rows.map((r) => { const o = { ...r }; for (const from of gone) delete o[from]; for (const [from, to] of kept) if (from in r) o[to] = r[from]; return o; });
  }
  // ---------- numbers: XML / CSV / SOAP vendors send "1.02" as text; the feed gives the website real numbers ----------
  // Only the standard numeric columns, and only text that is a plain decimal number. Stock and certificate numbers (which can start with 0),
  // prices with currency signs or thousands commas, "N/A" and the like are left exactly as the vendor sent them.
  const NUMERIC_FIELDS = ['carat', 'pricePerCarat', 'totalPrice', 'rapPrice', 'discount', 'length', 'width', 'depth', 'depthPct', 'tablePct', 'ratio', 'crownAngle', 'crownHeight', 'pavilionAngle', 'pavilionDepth'];
  const PLAIN_NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;
  const plainNumber = (v) => {
    if (typeof v !== 'string') return undefined;
    const t = v.trim();
    if (!PLAIN_NUMBER.test(t)) return undefined;
    const body = t.replace(/^[+-]/, '');
    const sig = (body.includes('.') ? body.replace(/0+$/, '') : body).replace(/\D/g, '').replace(/^0+/, ''); // significant digits; trailing zeros after the decimal point do not count
    if (sig.length > 15) return undefined; // more digits than a number can hold exactly
    const n = Number(t);
    if (!Number.isFinite(n) || (n === 0 && sig.length) || /e/i.test(String(n))) return undefined; // vanishingly small or huge values are left as the vendor sent them
    return n === 0 ? 0 : n; // never -0
  };
  function coerceNumbers(rows) {
    return rows.map((r) => {
      let o = r;
      for (const k of NUMERIC_FIELDS) { const n = plainNumber(r[k]); if (n !== undefined) { if (o === r) o = { ...r }; o[k] = n; } }
      return o;
    });
  }
  // ---------- pricing: the markup added on top of what the vendor charges ----------
  // The stored snapshot always keeps the vendor's own prices. The markup is applied when stock is read, so changing it takes effect at once, with no refetch.
  const DEFAULT_MARKUP = { type: 'none', value: 0 };
  const ROUND_STEPS = [0, 1, 5, 10, 50, 100];
  const money = (v, max, label, unit) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
    if (!Number.isFinite(n) || n < 0 || n > max) bad(`${label}: the value must be a number from 0 to ${max}${unit}`);
    return Math.round(n * 100) / 100;
  };
  /** One markup rule: none | percent | perCarat | tiered (a different percent or $/ct by carat size or price band), plus an optional minimum-margin floor and price rounding. */
  function cleanMarkup(m, label = 'Markup') {
    const type = m?.type ?? 'none';
    if (!['none', 'percent', 'perCarat', 'tiered'].includes(type)) bad(`${label}: type must be none, percent, perCarat or tiered`);
    const out = type === 'none' ? { ...DEFAULT_MARKUP } : { type };
    if (type === 'percent' || type === 'perCarat') out.value = money(m.value, type === 'percent' ? 1000 : 100000, label, type === 'percent' ? ' (percent)' : ' (dollars per carat)');
    if (type === 'tiered') {
      out.by = m.by ?? 'carat';
      if (!['carat', 'price'].includes(out.by)) bad(`${label}: tiers go by "carat" or "price"`);
      if (!Array.isArray(m.tiers) || m.tiers.length < 1 || m.tiers.length > 12) bad(`${label}: add 1 to 12 tiers`);
      let prev = 0;
      out.tiers = m.tiers.map((t, i) => {
        const last = i === m.tiers.length - 1;
        let upTo = null;
        if (!last) {
          upTo = typeof t?.upTo === 'number' ? t.upTo : typeof t?.upTo === 'string' && /^\d+(\.\d+)?$/.test(t.upTo.trim()) ? Number(t.upTo) : NaN;
          if (!Number.isFinite(upTo) || upTo <= prev || upTo > 1e9) bad(`${label}: tier ${i + 1} "up to" must be a number larger than the previous tier${i ? ` (${prev})` : ''}`);
          prev = upTo;
        } else if (t?.upTo !== null && t?.upTo !== undefined && t?.upTo !== '') bad(`${label}: the last tier covers everything above, so leave its "up to" empty`);
        const tt = t?.type ?? 'percent';
        if (!['percent', 'perCarat'].includes(tt)) bad(`${label}: tier ${i + 1} must be percent or perCarat`);
        return { upTo, type: tt, value: money(t?.value, tt === 'percent' ? 1000 : 100000, `${label} tier ${i + 1}`, tt === 'percent' ? ' (percent)' : ' (dollars per carat)') };
      });
    }
    if (m?.floor !== undefined && m.floor !== null && m.floor !== '' && Number(m.floor) !== 0) out.floor = money(m.floor, 1000, `${label} minimum margin`, ' (percent)');
    if (m?.round !== undefined && m.round !== null && m.round !== '' && Number(m.round) !== 0) { const r = Number(m.round); if (!ROUND_STEPS.includes(r)) bad(`${label}: round up to 1, 5, 10, 50 or 100 dollars (or leave empty)`); out.round = r; }
    return out;
  }
  function cleanPricing(p, base) {
    const keep = base?.hide; // an edit that does not mention the hidden columns keeps them
    if (p === null) return keep?.length ? { mode: 'global', hide: keep } : undefined;
    if (typeof p !== 'object' || Array.isArray(p)) bad('"pricing" must be an object');
    const mode = p.mode ?? 'global';
    if (!['global', 'custom'].includes(mode)) bad('Pricing mode must be global or custom');
    const out = { mode };
    if (mode === 'custom') out.markup = cleanMarkup(p.markup, 'This vendor\'s markup');
    if (p.hide !== undefined) {
      if (!Array.isArray(p.hide) || p.hide.length > 50 || p.hide.some((x) => typeof x !== 'string' || !x || x.length > 100)) bad('"hide" must be a list of column names');
      if (p.hide.length) out.hide = [...new Set(p.hide)];
    } else if (keep?.length) out.hide = keep;
    return out;
  }
  /** No file yet = no markup. A file that exists but cannot be read or is invalid is a problem: the website is blocked (never served at cost) until it is fixed. */
  function readPricing() {
    if (pricingMemo) return pricingMemo;
    let raw;
    try { raw = fs.readFileSync(pricingFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return (pricingMemo = { global: DEFAULT_MARKUP }); return { global: DEFAULT_MARKUP, problem: `data/pricing.json cannot be read (${e.code ?? e.message})` }; }
    try { return (pricingMemo = { global: cleanMarkup(JSON.parse(raw).global, 'Global markup') }); }
    catch (e) { return { global: DEFAULT_MARKUP, problem: `data/pricing.json is damaged or invalid: ${e.message}` }; } // not memoised: fixed as soon as the file is
  }
  function setPricing(cfg) {
    const global = cleanMarkup(cfg?.global, 'Global markup');
    fs.mkdirSync(path.dirname(pricingFile), { recursive: true });
    const tmp = `${pricingFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ global, updatedAt: new Date(now()).toISOString() }, null, 2) + '\n');
    fs.renameSync(tmp, pricingFile);
    pricingMemo = { global };
    mappedMemo.clear();
    log({ kind: 'admin', detail: `global markup set to ${markupLabel(global)}${global.floor ? `, minimum margin ${global.floor}%` : ''}${global.round ? `, rounded up to $${global.round}` : ''}` });
    return pricingMemo;
  }
  /** A vendor's own markup if it has one, else the global one. */
  const INVALID = { type: 'invalid', value: 0 };
  function effectiveMarkup(s) {
    if (s.pricing?.mode === 'custom') {
      try { return { ...cleanMarkup(s.pricing.markup, 'markup'), source: 'vendor' }; } catch { return { ...INVALID, source: 'vendor' }; } // a hand-edited bad value blocks the feed instead of selling at cost
    }
    const p = readPricing();
    return p.problem ? { ...INVALID, source: 'global' } : { ...p.global, source: 'global' };
  }
  const isActive = (m) => (m.type === 'percent' || m.type === 'perCarat' ? m.value > 0 : m.type === 'tiered' ? m.tiers.some((x) => x.value > 0) : false) || (m.type !== 'invalid' && (m.floor > 0 || m.round > 0));
  const markupLabel = (m) => (m.type === 'none' ? 'none' : m.type === 'tiered' ? `tiered by ${m.by}` : m.type === 'percent' ? `${m.value}%` : `$${m.value}/ct`);

  // ---------- currency: vendors may quote in another currency; everything is converted to US dollars first, then the markup is added ----------
  const PRICE_KEYS = ['pricePerCarat', 'totalPrice', 'rapPrice'];
  /** The currency a vendor's prices are in. A damaged value (hand-edited file) is kept as-is so the feed pauses instead of treating it as dollars. */
  const vendorCurrency = (s) => (s.currency === undefined || s.currency === null ? 'USD' : String(s.currency));
  const currencyOk = (c) => /^[A-Z]{3}$/.test(c);
  const vendorRate = (s) => { const c = vendorCurrency(s); return currencyOk(c) ? fx.rateOf(c) : null; };
  const needsRate = (s) => vendorCurrency(s) !== 'USD';
  /** Why a vendor's currency cannot be used right now, or null. */
  const currencyProblem = (s) => {
    const c = vendorCurrency(s);
    if (c === 'USD') return null;
    if (!currencyOk(c)) return `The currency "${c}" in this vendor's settings is not a three-letter code`;
    return fx.rateOf(c) ? null : `This vendor's prices are in ${c}, but ${fx.why(c)}`;
  };
  /** One stone with its prices converted from `rate` units per dollar into dollars. A price that cannot be read is removed rather than published in the wrong currency. */
  function toBase(it, rate) {
    if (!rate || rate === 1) return it;
    const o = { ...it };
    for (const k of PRICE_KEYS) {
      if (!(k in o)) continue;
      const kind = priceKind(o[k]);
      if (kind === 'ok') o[k] = r2(num(o[k]) / rate); else if (kind === 'bad') delete o[k];
    }
    return o;
  }

  /** The rule that applies to this stone: the plain markup, or the tier matching its carat size / cost price. A stone whose size cannot be read gets the last (largest) tier. */
  function ruleFor(m, o) {
    if (m.type !== 'tiered') return m;
    const ppc = num(o.pricePerCarat), tot = num(o.totalPrice), car = num(o.carat);
    const x = m.by === 'carat' ? car : tot > 0 ? tot : ppc > 0 && car > 0 ? ppc * car : null;
    if (x === null || !(x > 0)) return m.tiers[m.tiers.length - 1];
    return m.tiers.find((t) => t.upTo === null || x <= t.upTo) ?? m.tiers[m.tiers.length - 1];
  }
  const roundUp = (x, step) => (step > 0 ? r2(Math.ceil(r2(x) / step) * step) : x);
  /** One stone with the markup added to pricePerCarat and totalPrice. Prices that are missing or zero (the vendor's "no price") are left alone. */
  function markupItem(it, m) {
    const o = { ...it };
    if (!m || !isActive(m)) return o;
    for (const k of ['pricePerCarat', 'totalPrice']) if (k in o && priceKind(o[k]) === 'bad') delete o[k]; // never publish a price we could not mark up
    const ppc = num(o.pricePerCarat), tot = num(o.totalPrice);
    const hasP = ppc > 0, hasT = tot > 0;
    const rule = ruleFor(m, o);
    const k = rule.type === 'percent' ? 1 + rule.value / 100 : 1;
    const floorK = 1 + (m.floor ?? 0) / 100;
    const step = m.round ?? 0;
    let nppc = ppc;
    if (rule.type === 'percent' || rule.type === 'perCarat') {
      if (hasP) nppc = rule.type === 'percent' ? r2(ppc * k) : r2(ppc + rule.value);
      if (hasT) {
        if (rule.type === 'percent') o.totalPrice = r2(tot * k);
        else {
          const carat = num(o.carat) > 0 ? num(o.carat) : hasP ? tot / ppc : null;
          if (carat) o.totalPrice = r2(tot + rule.value * carat);
          else delete o.totalPrice; // cannot be worked out, and the vendor's own total must not be published
        }
      }
    }
    if (hasP) { // the minimum margin is a floor on what is published, whatever the tier says
      if (m.floor > 0) nppc = Math.max(nppc, r2(ppc * floorK));
      nppc = roundUp(nppc, step); o.pricePerCarat = nppc;
    }
    if (hasT && 'totalPrice' in o) {
      let nt = num(o.totalPrice);
      if (m.floor > 0) nt = Math.max(nt, r2(tot * floorK));
      o.totalPrice = roundUp(nt, step);
    }
    // A discount-to-list figure would reveal the vendor's price. Recompute it from the new price, or remove it if that is not possible.
    if ('discount' in o) {
      const rap = num(o.rapPrice), d = num(o.discount);
      if (hasP && rap > 0 && d !== null) {
        if (Math.abs(d - (ppc / rap - 1) * 100) <= 1) o.discount = r2((nppc / rap - 1) * 100);
        else if (Math.abs(d - (1 - ppc / rap) * 100) <= 1) o.discount = r2((1 - nppc / rap) * 100);
        else delete o.discount;
      } else delete o.discount;
    }
    return o;
  }
  /** What the website gets: markup added, and any columns the owner chose to hide removed. */
  function publish(items, m, hide, map = {}) {
    const active = isActive(m);
    if (!active && !hide.length) return items;
    // match case- and space-insensitively, and by the vendor's original column name as well as its renamed one
    const hidden = new Set(hide.map(normName));
    const gone = new Set([...hidden, ...Object.entries(map ?? {}).filter(([from]) => hidden.has(normName(from))).map(([, to]) => normName(to))]);
    return items.map((it) => { const o = active ? markupItem(it, m) : { ...it }; if (gone.size) for (const k of Object.keys(o)) if (gone.has(normName(k))) delete o[k]; return o; });
  }
  const PRICEISH = /rate|price|value|amount|dollar|cost|disc|net|rap|usd|fob|margin|tot(al)?\b|cash|ask|bid|ppc|pcarat|dcaret|sell|buy|pay/i;
  const SHOWN_PRICE = new Set(['pricePerCarat', 'totalPrice', 'rapPrice', 'discount']);
  const dropFor = (s, mk) => (isActive(mk) || needsRate(s) ? SHOWN_PRICE : null); // price columns that would collide with a mapped one are dropped, never published as-is
  const looksLikePrice = (x) => !SHOWN_PRICE.has(x) && (PRICEISH.test(x) || PRICE_WORDS.has(normName(x)));
  /** Everything the Pricing page needs: each vendor's setting, the effective markup, and which price-like columns would still be published as-is. */
  function pricingOverview() {
    return { global: readPricing().global, vendors: [...load().values()].map((s) => {
      const snap = readSnapshot(s.id);
      if (snap) view(s, snap);
      const keys = snap ? [...(mappedMemo.get(s.id)?.keys ?? [])] : null;
      const rawKeys = new Set(snap?.fields ?? []);
      const hidden = s.pricing?.hide ?? [];
      return { id: s.id, name: s.name, status: s.status, pricing: s.pricing ?? { mode: 'global' }, effective: effectiveMarkup(s), currency: vendorCurrency(s), currencyProblem: currencyProblem(s),
        priceMapped: keys ? { pricePerCarat: keys.includes('pricePerCarat'), totalPrice: keys.includes('totalPrice') } : null,
        otherPriceColumns: keys ? keys.filter(looksLikePrice) : [], hidden,
        staleHidden: snap ? hidden.filter((h) => !keys.some((k) => normName(k) === normName(h)) && !rawKeys.has(h)) : [] };
    }), problem: readPricing().problem ?? null };
  }
  /** The public feed never goes out at cost: if a markup is set but cannot be applied, the vendor answers 503 until that is fixed. */
  function assertPublishable(s, snap) {
    const m = effectiveMarkup(s);
    if (m.type === 'invalid') throw new HubError('Pricing settings are invalid - the feed is paused until they are fixed', 'pricing_not_ready', 503);
    const cp = needsRate(s) && snap.rows.length ? currencyProblem(s) : null;
    if (cp) throw new HubError(`${cp} - the feed is paused until a rate is added on the Pricing page`, 'pricing_not_ready', 503);
    if ((isActive(m) || needsRate(s)) && snap.rows.length) {
      const keys = mappedMemo.get(s.id)?.keys;
      if (!keys?.has('pricePerCarat') && !keys?.has('totalPrice')) throw new HubError(`${isActive(m) ? 'A markup is set' : 'This vendor quotes in another currency'} but its price columns are not mapped - the feed is paused until they are`, 'pricing_not_ready', 503);
    }
  }
  const previewMarkup = ({ markup, item } = {}) => markupItem(item && typeof item === 'object' ? item : {}, cleanMarkup(markup, 'Markup'));

  function view(s, snap) {
    const mk = effectiveMarkup(s), hide = s.pricing?.hide ?? [];
    const cur = vendorCurrency(s), rt = vendorRate(s);
    const key = `${snap.fetchedAt}|${JSON.stringify(s.fieldMap ?? {})}|${JSON.stringify(mk)}|${hide.join(',')}|${cur}:${rt?.rate ?? 'x'}`;
    let m = mappedMemo.get(s.id);
    if (m?.key !== key) {
      const own = coerceNumbers(applyFieldMap(snap.rows, s.fieldMap, snap.fields, dropFor(s, mk)));
      const items = publish(rt && rt.rate !== 1 ? own.map((it) => toBase(it, rt.rate)) : own, mk, hide, s.fieldMap); // with no usable rate the console still shows the vendor's own figures; the public feed is blocked by assertPublishable
      m = { key, items, fields: [], keys: new Set() };
      for (const r of items) for (const k of Object.keys(r)) m.keys.add(k); // every column in every row (the 50-row sample can miss late ones)
      m.fields = fieldsOf(items); mappedMemo.set(s.id, m);
    }
    return { supplier: s.id, fetchedAt: snap.fetchedAt, format: snap.format, count: snap.count, rawFields: snap.fields, fields: m.fields, items: m.items };
  }

  /** Saves a new list of stones as the vendor's current stock and records what changed since the previous one. Throws (keeping the old data) when the new list is empty. */
  function commit(s, r) {
    const id = s.id;
    const cur = vendorCurrency(s);
    const snap = { supplier: id, ...(cur !== 'USD' ? { currency: cur } : {}), fetchedAt: new Date(now()).toISOString(), format: r.format, count: r.rows.length, fields: r.fields ?? fieldsOf(r.rows), pages: r.pages, truncated: r.truncated, rows: r.rows };
    const prev = readSnapshot(id);
    if (!r.rows.length && prev?.count > 0) throw new HubError(`${s.name} returned an empty list. The last good data (${prev.count} stones) is being kept - if it really has no stock, pause the vendor.`, 'empty_response', 502);
    writeSnapshot(id, snap);
    if (prev && (prev.currency ?? 'USD') === cur && !r.truncated && !prev.truncated && !(prev.count >= 50 && r.rows.length < prev.count * 0.2)) { // after a currency switch the old list is in other units: this refresh is only a new baseline // new / sold / repriced stones since the last refresh (the very first fetch is only a baseline)
      try {
        const mk = effectiveMarkup(s);
        const mapped = (x) => coerceNumbers(applyFieldMap(x.rows, s.fieldMap, x.fields, dropFor(s, mk)));
        const d = diffItems(mapped(prev), mapped(snap));
        const n = changes.record(id, d, cur);
        if (n.added || n.removed || n.repriced) log({ kind: 'changes', vendor: id, ok: true, detail: `${n.added} new, ${n.removed} gone, ${n.repriced} repriced` });
      } catch { /* history is a convenience: never fail a refresh because of it */ }
    }
    return snap;
  }
  async function refresh(id) {
    const s = get(id);
    const t0 = now();
    try {
      const r = await acquire(s);
      const snap = commit(s, r);
      log({ kind: 'fetch', vendor: id, ok: true, detail: `${r.rows.length} items (${r.format}${r.pages > 1 ? `, ${r.pages} pages` : ''})${r.truncated ? ' - stopped at the page limit' : ''}`, ms: now() - t0 });
      return snap;
    } catch (e) {
      log({ kind: 'fetch', vendor: id, ok: false, detail: e.message, ms: now() - t0 });
      throw e;
    }
  }
  /** A vendor without an API: its stock file (Excel .xlsx, or CSV as text or bytes) replaces the current list. A first upload also suggests the field mapping. */
  function uploadStock(id, input, { sheet } = {}) {
    const s = get(id);
    if (s.protocol !== 'upload') throw new HubError(`${s.name} is fetched from its API - uploads are only for vendors without one`, 'invalid', 400);
    let parsed, format = 'csv';
    try {
      if (Buffer.isBuffer(input) && isXlsx(input)) { parsed = parseXlsx(input, { sheet }); format = 'xlsx'; }
      else if (Buffer.isBuffer(input) && isOldExcel(input)) throw new CsvError('This looks like an old Excel file (.xls) or a password-protected workbook. In Excel remove any password, choose File > Save As > Excel Workbook (.xlsx) (or CSV), and upload that.');
      else parsed = parseCsv(Buffer.isBuffer(input) ? decodeText(input) : input);
    } catch (e) { if (e instanceof CsvError) throw new HubError(e.message, 'invalid', 400); throw e; }
    const t0 = now();
    const snap = commit(s, { rows: parsed.rows, format, pages: 1, truncated: false, fields: parsed.columns });
    if (!Object.keys(s.fieldMap ?? {}).length) { const m = suggestMapping(snap.fields); if (Object.keys(m).length) { s.fieldMap = m; saveConfig(s); } }
    log({ kind: 'upload', vendor: id, ok: true, detail: `${snap.count} stones from ${format === 'xlsx' ? `an Excel file (sheet "${parsed.sheet}")` : 'a CSV file'} (${parsed.columns.length} columns)`, ms: now() - t0 });
    return { ...summary(get(id)), count: snap.count, columns: parsed.columns.length, ...(format === 'xlsx' ? { sheet: parsed.sheet, sheets: parsed.sheets } : {}) };
  }

  /** Cached stock: fresh snapshot if within TTL, else live fetch; falls back to a stale snapshot if the supplier is down. */
  async function getStock(id, { force = false, forPublic = false } = {}) {
    let s = get(id);
    if (s.status === 'paused' || s.status === 'retired') throw new HubError(`${s.name} is ${s.status}`, 'vendor_disabled', 503);
    const ttl = (s.cache?.ttlSeconds ?? 900) * 1000;
    const snap = readSnapshot(id);
    const out = (snapshot, extra) => { const v = { ...view(s, snapshot), ...extra }; if (forPublic) assertPublishable(s, snapshot); return v; };
    if (s.protocol === 'upload') { if (snap) return out(snap, { cache: 'hit' }); throw new HubError(`No stock file has been uploaded for ${s.name} yet`, 'no_data', 503); }
    if (snap && !force && now() - Date.parse(snap.fetchedAt) < ttl) return out(snap, { cache: 'hit' });
    if (!inflight.has(id)) inflight.set(id, refresh(id).finally(() => inflight.delete(id)));
    try {
      const fresh = await inflight.get(id);
      s = get(id); // settings may have been changed while the vendor was being called
      return out(fresh, { cache: 'miss' });
    } catch (e) {
      if (e instanceof HubError && e.code === 'pricing_not_ready') throw e;
      if (snap) return out(snap, { cache: 'stale', warning: e.code === 'rate_limited' ? 'The vendor only allows a refresh every few minutes; serving the saved data' : 'The vendor could not be reached; serving the last good data', reason: e.message, reasonCode: e.code });
      throw e;
    }
  }

  /** The latest saved stock of a live vendor, never calling the vendor. Null when there is nothing to serve yet. */
  function peekOf(s) {
    if (s.status !== 'live') return null;
    const snap = readSnapshot(s.id);
    if (!snap) return null;
    const v = view(s, snap);
    assertPublishable(s, snap);
    const age = now() - Date.parse(snap.fetchedAt);
    return { id: s.id, name: s.name, items: v.items, fetchedAt: snap.fetchedAt, key: mappedMemo.get(s.id).key, ageMs: age, stale: s.protocol !== 'upload' && age >= (s.cache?.ttlSeconds ?? 900) * 1000 };
  }
  /** Refresh a vendor in the background when its saved stock has expired (a request never waits for it). */
  function touchOf(s) {
    if (s.status !== 'live' || s.protocol === 'upload') return;
    const snap = readSnapshot(s.id);
    if (snap && now() - Date.parse(snap.fetchedAt) < (s.cache?.ttlSeconds ?? 900) * 1000) return;
    getStock(s.id).catch(() => {});
  }
  /** For the combined feed: every live vendor in scope, loaded from disk once. */
  function feedSources(scope) {
    const reg = [...load().values()].filter((s) => s.status === 'live' && (scope.includes('*') || scope.includes(s.id))).sort((a, b) => (a.id < b.id ? -1 : 1));
    const peeks = [], skipped = [];
    for (const s of reg) {
      try { touchOf(s); const p = peekOf(s); if (p) peeks.push(p); else skipped.push(s.id); } catch { skipped.push(s.id); }
    }
    return { peeks, skipped, ids: reg.map((s) => s.id) };
  }
  const peekStock = (id) => peekOf(get(id));
  const touch = (id) => { try { touchOf(get(id)); } catch { /* unknown vendor */ } };
  /** Recent new / gone / repriced stones of a vendor with the markup applied, for the public changes feed. */
  function changeEventsOf(s) {
    if (s.status !== 'live') return [];
    const snap = readSnapshot(s.id);
    if (!snap) return [];
    view(s, snap); assertPublishable(s, snap);
    const mk = effectiveMarkup(s), hide = s.pricing?.hide ?? [];
    const vc = vendorCurrency(s), rate = vendorRate(s)?.rate ?? 1;
    const rateOfEvent = (e) => { const ec = e.c ?? 'USD'; return ec === vc ? rate : ec === 'USD' ? 1 : fx.rateOf(ec)?.rate ?? null; }; // an event keeps the currency it was recorded in
    const pubWith = (it, er) => publish([toBase(it, er)], mk, hide, s.fieldMap)[0];
    const out = [];
    for (const e of changes.events(s.id)) {
      const er = rateOfEvent(e);
      if (er === null) continue; // recorded in a currency that has no rate now: left out rather than guessed
      const o = { at: e.at, type: e.type, item: pubWith(e.item, er) };
      if (e.was) {
        const w = markupItem(toBase({ ...e.item, ...e.was }, er), mk);
        o.was = Object.fromEntries(['pricePerCarat', 'totalPrice'].filter((k) => k in e.was && k in w).map((k) => [k, w[k]]));
        if (['pricePerCarat', 'totalPrice'].every((k) => !(k in o.was) || o.was[k] === o.item[k])) continue; // rounding hid the vendor's change: nothing changed for the customer
      }
      out.push(o);
    }
    return out;
  }
  const changeEvents = (id) => changeEventsOf(get(id));
  /** Change events of every live vendor in scope, with the registry loaded once. */
  function changesFor(scope) {
    const out = [];
    for (const s of [...load().values()].filter((x) => x.status === 'live' && (scope.includes('*') || scope.includes(x.id))).sort((a, b) => (a.id < b.id ? -1 : 1))) {
      try { out.push({ id: s.id, events: changeEventsOf(s), daily: changes.daily(s.id) }); } catch { /* a vendor whose pricing is not ready is left out */ }
    }
    return out;
  }
  const changeDaily = (id) => changes.daily(id);

  function exportCsv(id) {
    const snap = readSnapshot(id);
    if (!snap) throw new HubError('No data yet - refresh from the supplier first', 'no_data', 404);
    const { items } = view(get(id), snap);
    const cols = [...new Set(items.flatMap((r) => Object.keys(r)))];
    const NUM = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
    const q = (v) => { v = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); if (/^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && !NUM.test(v))) v = `'${v}`; return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
    return [cols.map(q).join(','), ...items.map((r) => cols.map((c) => q(r[c])).join(','))].join('\n');
  }

  // ---------- console (sandboxed test call) ----------
  const summarise = (rows) => ({ count: rows.length, fields: fieldsOf(rows), sample: rows.slice(0, 5) });
  async function testCall(id, { operation } = {}) {
    const s = get(id);
    if (s.protocol === 'upload') throw new HubError(`${s.name} has no API to test - upload its stock file on the Overview tab`, 'upload_only', 400);
    const t0 = now();
    if (s.protocol === 'rest') {
      const vf = mkValueFor();
      assertCreds(s, vf);
      const page = firstPage(s);
      const loginStep = s.rest.auth?.type === 'login' ? `# 1. log in\n${previewRequest(buildLoginRequest(s, vf, { mask: true }))}\n\n# 2. fetch the stock with the token from step 1\n` : '';
      const request = { endpoint: s.endpoint, method: s.rest.method, preview: loginStep + previewRequest(buildRequest(s, vf, { mask: true, page })) };
      let r;
      const red = redactor(s, vf);
      try { r = await gated(s, () => fetchRest(s, vf, { fetchImpl, firstPageOnly: true, lenient: true, redact: red })); }
      catch (e) { const m = scrub(s, e.message); log({ kind: 'console', vendor: id, ok: false, detail: m }); return { ok: false, request, ms: now() - t0, status: e.status, error: m }; }
      const raw = red(String(r.raw ?? ''));
      // A vendor that allows one request per N minutes must not have that request wasted: a complete, unpaged answer is kept as the cached data.
      let kept = false;
      if (s.rateLimit?.minIntervalSeconds && !r.parseError && r.rows.length && (s.rest.pagination?.type ?? 'none') === 'none') {
        writeSnapshot(id, { supplier: id, fetchedAt: new Date(now()).toISOString(), format: r.format, count: r.rows.length, fields: fieldsOf(r.rows), pages: 1, truncated: false, rows: r.rows });
        kept = true;
      }
      log({ kind: 'console', vendor: id, ok: true, detail: `HTTP ${r.status}: ${raw.length} chars${kept ? ' - saved as the cached data (this vendor limits how often it can be called)' : ''}`, ms: now() - t0 });
      return { ok: true, request, ms: now() - t0, status: r.status, rawLength: raw.length, raw: raw.slice(0, 200_000), truncated: raw.length > 200_000, savedAsCache: kept,
        paged: (s.rest.pagination?.type ?? 'none') !== 'none', parsed: r.parseError ? { error: red(r.parseError) } : { format: r.format, ...summarise(r.rows) } };
    }
    const op = operation || s.soap.operation;
    if (![s.soap.operation, s.soap.pingOperation].filter(Boolean).includes(op)) bad(`Only the configured operations can be called (${[s.soap.operation, s.soap.pingOperation].filter(Boolean).join(', ')})`);
    const main = op === s.soap.operation;
    const params = main ? paramValues(s) : [];
    const masked = (main ? s.params : []).map((p) => ({ name: p.name, value: p.env ? '••••••••' : p.value }));
    const body = buildEnvelope({ namespace: s.soap.namespace, operation: op, params: masked });
    const request = { endpoint: s.endpoint, soapAction: opInfo(s, op).soapAction, body };
    request.preview = `POST ${request.endpoint}\nSOAPAction: "${request.soapAction}"\n\n${body}`;
    let result;
    try { result = await gated(s, () => callOp(s, op, params)); } catch (e) { const m = scrub(s, e.message); log({ kind: 'console', vendor: id, ok: false, detail: `${op}: ${m}` }); return { ok: false, request, ms: now() - t0, error: m }; }
    const raw = scrub(s, typeof result === 'string' ? result : JSON.stringify(result, null, 2));
    let parsed;
    try { const p = parsePayload(result, { recordPath: s.response?.recordPath }); parsed = { format: p.format, ...summarise(p.rows) }; } catch (e) { parsed = { error: scrub(s, e.message) }; }
    log({ kind: 'console', vendor: id, ok: true, detail: `${op}: ${raw.length} chars`, ms: now() - t0 });
    return { ok: true, request, ms: now() - t0, rawLength: raw.length, raw: raw.slice(0, 200_000), truncated: raw.length > 200_000, parsed };
  }

  // ---------- auto-setup ----------
  const PAGE_SIZES = new Set([10, 20, 25, 30, 50, 100, 200, 250, 500, 1000]);
  /**
   * Pair the configured inputs with the names the service description lists. A value always stays with its own field:
   * first by the same name (any letter case), then by role (user name / password / token or key, judged by the credential name), then by position.
   * The result follows the service's own order, which SOAP requires.
   */
  function matchParams(cfg, wsdl) {
    const role = (name, env) => { const t = `${name ?? ''} ${env ?? ''}`.toLowerCase(); return /pass|pwd/.test(t) ? 'pass' : /user|login|uid|name/.test(t) ? 'user' : /token|key|secret|auth/.test(t) ? 'key' : null; };
    const free = new Set(cfg.map((_, i) => i)), pick = new Map(); // wsdl index -> config index
    const take = (wi, ci) => { pick.set(wi, ci); free.delete(ci); };
    wsdl.forEach((w, wi) => { const ci = [...free].find((c) => (cfg[c].name ?? '').toLowerCase() === w.name.toLowerCase()); if (ci !== undefined) take(wi, ci); });
    wsdl.forEach((w, wi) => { if (pick.has(wi)) return; const r = role(w.name); if (!r) return; const ci = [...free].find((c) => role(cfg[c].name, cfg[c].env) === r); if (ci !== undefined) take(wi, ci); });
    wsdl.forEach((w, wi) => { if (pick.has(wi)) return; const ci = Math.min(...free); take(wi, ci); });
    return wsdl.map((w, wi) => ({ ...cfg[pick.get(wi)], name: w.name }));
  }
  async function autoSetup(id) {
    if (get(id).protocol === 'upload') throw new HubError('Auto-setup only applies to vendors with an API. Upload this vendor\'s stock file on the Overview tab.', 'not_applicable', 400);
    const steps = [];
    const step = (name, ok, detail, warn = false) => steps.push({ name, ok, detail, ...(warn ? { warn: true } : {}) });
    let s = get(id);
    const soap = s.protocol === 'soap-1.1';

    if (soap) {
      // 1. Is the service reachable at all (no login needed)?
      if (s.soap.pingOperation) {
        try { await callOp(s, s.soap.pingOperation, []); step('Reach the service', true, `${s.soap.pingOperation} answered`); }
        catch (e) { step('Reach the service', false, scrub(s, e.message)); }
      }
      // 2. Learn the real SOAP names from the WSDL.
      if (s.wsdl) {
        try {
          const w = await inspect(id);
          if (!w.found) step('Read WSDL', false, `Operation "${s.soap.operation}" not found. Available: ${w.operations.join(', ') || 'none'}`);
          else {
            const patch = { soap: { namespace: w.namespace ?? s.soap.namespace, soapAction: w.soapAction ?? s.soap.soapAction, resultElement: `${s.soap.operation}Result` } };
            const changed = [];
            if (w.namespace && w.namespace !== s.soap.namespace) changed.push('namespace');
            if (w.soapAction && w.soapAction !== s.soap.soapAction) changed.push('SOAPAction');
            if (w.params.length === s.params.length) {
              const renamed = matchParams(s.params, w.params); // in the service's own order (SOAP needs it), each value kept with its own field
              if (renamed.some((p, i) => p.name !== s.params[i].name)) changed.push('parameter names');
              patch.params = renamed;
            } else changed.push(`(WSDL lists ${w.params.length} parameter${w.params.length === 1 ? '' : 's'}${w.params.length ? `: ${w.params.map((p) => p.name).join(', ')}` : ''} but ${s.params.length} ${s.params.length === 1 ? 'is' : 'are'} configured - left unchanged)`);
            s = validate(patch, s); saveConfig(s);
            step('Read WSDL', true, changed.length ? `Updated ${changed.join(', ')}` : 'Settings already match the WSDL');
          }
        } catch (e) { step('Read WSDL', false, `${e.message} - continuing with current settings`); }
      }
    }

    // 3. Try every credential combination until one returns data.
    const refs = refsOf(s);
    const choices = refs.map((r) => [...new Set([envVal(r.env), ...(r.envAlt ?? []).map(envVal)].filter(Boolean))]);
    if (choices.some((c) => !c.length)) {
      step('Log in', false, `Missing credentials: ${[...new Set(refs.filter((r, i) => !choices[i].length).map((r) => r.env))].join(', ')}`);
      return { ok: false, steps, summary: summary(s) };
    }
    const combos = choices.reduce((acc, c) => acc.flatMap((a) => c.map((v) => [...a, v])), [[]]).slice(0, 8);
    let win = null, lastErr = '', rateStopped = false;
    for (const [n, combo] of combos.entries()) {
      try {
        const r = await acquire(s, new Map(refs.map((ref, i) => [ref, combo[i]])));
        if (!r.rows.length) { lastErr = 'Request accepted but the list was empty'; continue; }
        win = { combo, ...r };
        step(refs.length ? 'Log in' : 'Fetch', true, `${refs.length > 1 || combos.length > 1 ? `Attempt ${n + 1} of ${combos.length}: ` : ''}${r.rows.length} items (${r.format}${r.pages > 1 ? `, ${r.pages} pages` : ''})`);
        break;
      } catch (e) {
        if (e.code === 'rate_limited' && n > 0) { rateStopped = true; break; } // keep the real error of the attempt that was made
        lastErr = e.message;
      }
    }
    if (!win) { step('Log in', false, rateStopped ? `Attempt 1 failed: ${lastErr}. The other ${combos.length - 1} saved credential combination(s) were not tried because ${s.name} allows only one request every ${Math.round(s.rateLimit.minIntervalSeconds / 60) || 1} minutes. Correct the credentials, wait, and run auto-setup again.` : `${combos.length} credential combination(s) failed. Last response: ${lastErr}`); log({ kind: 'setup', vendor: id, ok: false, detail: lastErr }); return { ok: false, steps, summary: summary(s) }; }

    // 4. Remember the winning credentials, save the data, suggest the mapping, go live.
    refs.forEach((r, i) => { if (win.combo[i] !== envVal(r.env)) { setCredential(id, r.env, win.combo[i]); step('Credentials', true, `Working value for ${r.env} was an alternate - now saved as the primary`); } });
    const snap = { supplier: id, fetchedAt: new Date(now()).toISOString(), format: win.format, count: win.rows.length, fields: fieldsOf(win.rows), pages: win.pages, truncated: win.truncated, rows: win.rows };
    writeSnapshot(id, snap);
    if (!soap && (s.rest.pagination?.type ?? 'none') === 'none' && PAGE_SIZES.has(snap.count)) step('Pagination check', true, `Exactly ${snap.count} items came back - that is a typical page size. If the vendor has more, set Pagination on the Connection tab.`, true);
    if (win.truncated) step('Page limit', true, 'Stopped at the maximum pages setting - raise it on the Connection tab if the vendor has more.', true);
    s = get(id); // re-read: another edit may have landed while the login attempts were running
    const next = s.status === 'unverified' ? { status: 'live' } : {};
    if (!Object.keys(s.fieldMap ?? {}).length) {
      const sug = suggestMapping(snap.fields);
      if (Object.keys(sug).length) { next.fieldMap = sug; step('Field mapping', true, `Suggested ${Object.keys(sug).length} of ${snap.fields.length} fields - review them in the Mapping tab`); }
      else step('Field mapping', false, 'No standard field names recognised - map them manually');
    }
    // A vendor goes live only when its columns are understood: a stone id and a carat weight must be mapped. Otherwise unreadable rows (an error message, a
    // list of the wrong thing) would be published into the feed.
    const mapped = new Set([...Object.values(next.fieldMap ?? s.fieldMap ?? {}), ...snap.fields.filter((f) => CANONICAL_FIELDS.includes(f))]); // columns already named like ours need no mapping
    const understood = mapped.has('stockId') && mapped.has('carat');
    if (next.status && !understood) delete next.status;
    s = validate(next, s); saveConfig(s);
    if (!understood && s.status === 'unverified') {
      step('Go live', false, `${snap.count} items cached, but the stone id or the carat column was not recognised, so the vendor was NOT marked live. Open the Field mapping tab, map them, save, then set the status to Live.`);
      log({ kind: 'setup', vendor: id, ok: false, detail: `${snap.count} items cached; fields not recognised, left unverified` });
      return { ok: false, steps, summary: summary(s) };
    }
    step('Go live', true, next.status ? `${snap.count} items cached. Vendor marked live.` : `${snap.count} items cached. Status left as "${s.status}".`);
    log({ kind: 'setup', vendor: id, ok: true, detail: next.status ? `live with ${snap.count} items` : `${snap.count} items cached` });
    return { ok: true, steps, summary: summary(s) };
  }

  return {
    list, get, summary, load, problems: getProblems, create, update, archive, readDocs, saveDocs, setCredential, inspect, fetchRaw,
    getPricing: () => readPricing(), setPricing, pricingOverview, previewMarkup,
    fx, rates: () => fx.status(), setRates: (b, o) => { try { return fx.set(b, o); } catch (e) { throw asHubError(e); } }, refreshRates: async () => { try { return await fx.refresh({ throttle: true }); } catch (e) { throw asHubError(e); } },
    historyList, historyRestore, paths: () => ({ suppliersDir, dataDir: path.dirname(snapshotDir) }),
    getStock, uploadStock, peekStock, touch, feedSources, changesFor, changeEvents, changeDaily, refresh: (id) => getStock(id, { force: true }), exportCsv, testCall, autoSetup, events: () => events, log,
    /** The saved stones of a vendor as they would be published (markup included), whatever its status: for the read-only comparison command. */
    stonesFor: (id) => {
      const s = get(id), snap = readSnapshot(id);
      if (!snap) return fs.existsSync(snapFile(id)) ? { name: s.name, status: s.status, unreadable: true } : null; // a saved file that cannot be read is not the same as no file
      return { name: s.name, status: s.status, fetchedAt: snap.fetchedAt, items: view(s, snap).items };
    },
    rawFields: (id) => readSnapshot(id)?.fields ?? [],
    suggest: (id) => suggestMapping((readSnapshot(id)?.fields) ?? []),
    sample: (id) => { const s = readSnapshot(id); return s ? s.rows.slice(0, 5) : []; },
  };
}
