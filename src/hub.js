// Supplier registry + cached stock retrieval + management operations. One supplier = one folder under suppliers/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callSoap, inspectWsdl, buildEnvelope } from './soap.js';
import { parsePayload } from './parse.js';
import { suggestMapping } from './mapping.js';
import { writeEnvVar } from './envfile.js';
import { fetchRest, buildRequest, previewRequest, restRefs, firstPage, HEADER_RE, PARAM_RE, BLOCKED_HEADERS } from './rest.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const ENV_RE = /^[A-Z][A-Z0-9_]{1,60}$/;
const NAME_RE = /^[A-Za-z_][\w.-]*$/;
// Names a vendor config may never point at: the hub's own settings, system variables and common cloud/tool credentials.
const RESERVED_ENV = new Set(['ADMIN_PASSWORD', 'DIACROWN_API_KEY', 'COOKIE_SECURE', 'ALLOWED_ORIGINS', 'HOST', 'PORT', 'PUBLIC_BASE_URL', 'TRUST_PROXY', 'DATA_DIR', 'SUPPLIERS_DIR', 'ENV_FILE', 'PATH', 'HOME', 'USER', 'USERNAME', 'SHELL', 'PWD', 'OLDPWD', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TERM', 'HOSTNAME', 'CI', 'DEBUG', 'NODE']);
const RESERVED_PREFIX = /^(NODE_|NPM_|AWS_|AZURE_|GOOGLE_|GCP_|GCLOUD_|GITHUB_|GH_|ANTHROPIC_|OPENAI_|SSH_|LD_|KUBE|DOCKER_|CLAUDE|HTTP_?PROXY|HTTPS_?PROXY|NO_PROXY|SSL_|SYSTEMROOT|WINDIR|PROGRAM|APPDATA|LOCALAPPDATA|USERPROFILE|COMPUTERNAME)/;
export const isReservedEnv = (n) => RESERVED_ENV.has(n) || RESERVED_PREFIX.test(n);
const STATUSES = ['unverified', 'live', 'paused', 'retired'];
const PROTOCOLS = ['soap-1.1', 'rest'];
const AUTH_TYPES = ['none', 'bearer', 'basic', 'header', 'query'];
const PAGING = ['none', 'page', 'offset', 'next'];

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
  envFile = process.env.ENV_FILE || path.join(ROOT, '.env'),
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const memo = new Map();
  const mappedMemo = new Map();
  const inflight = new Map();
  const events = [];
  const log = (e) => { events.unshift({ ts: new Date(now()).toISOString(), ...e }); events.length = Math.min(events.length, 300); };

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
        for (const k of ['name', 'protocol', 'endpoint']) if (!s[k]) throw new Error(`missing "${k}"`);
        if (s.protocol === 'rest') s.rest ??= {};
        else { s.params ??= []; s.soap ??= {}; }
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
  const saveConfig = (s) => {
    fs.writeFileSync(path.join(dirOf(s.id), 'supplier.json'), JSON.stringify(s, null, 2) + '\n');
    mappedMemo.delete(s.id);
  };

  /** Every secret-bearing field of a vendor (same { env, envAlt } shape for SOAP params and REST auth/query/header/body fields). */
  const refsOf = (s) => (s.protocol === 'rest' ? restRefs(s.rest) : (s.params ?? []).filter((p) => p.env));
  const envVal = (n) => (isReservedEnv(n) ? undefined : env[n]);
  const credentialNames = (s) => [...new Set(refsOf(s).flatMap((r) => [r.env, ...(r.envAlt ?? [])]).filter(Boolean))];
  const credentialStatus = (s) => credentialNames(s).map((n) => ({ env: n, set: Boolean(envVal(n)), primary: refsOf(s).some((r) => r.env === n) }));
  /** override: Map(ref -> value) used by auto-setup to try alternates without touching saved settings. */
  const mkValueFor = (override) => (ref) => (override?.has(ref) ? override.get(ref) : ref.env ? envVal(ref.env) : ref.value);
  /** Remove any secret value of this vendor from a message before it is logged, shown or returned. */
  const scrub = (s, text) => {
    let out = String(text ?? '');
    for (const n of credentialNames(s)) { const v = envVal(n); if (v && v.length >= 4) for (const form of new Set([v, encodeURIComponent(v), Buffer.from(v).toString('base64')])) out = out.split(form).join('[hidden]'); }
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
      https: s.endpoint.startsWith('https:'), cacheTtlSeconds: s.cache?.ttlSeconds ?? 900,
      credentials: credentialStatus(s), docs: `suppliers/${s.id}/API.md`,
      lastFetch: snap ? { at: snap.fetchedAt, count: snap.count, format: snap.format, pages: snap.pages ?? 1, truncated: Boolean(snap.truncated) } : null,
    };
  };
  const list = () => [...load().values()].map(summary);
  const getProblems = () => problems;

  // ---------- validation of edits ----------
  function cleanRef(p, { named = true, label = 'field' } = {}) {
    if (!p || typeof p !== 'object') bad(`${label} is missing`);
    const r = {};
    if (named) {
      if (typeof p.name !== 'string' || !PARAM_RE.test(p.name.trim())) bad(`${label}: name is required (letters, digits, _ . - [ ] up to 60 characters)`);
      r.name = p.name.trim();
    }
    if (p.env) {
      if (!ENV_RE.test(p.env) || isReservedEnv(p.env)) bad(`${label}: env var "${p.env}" must be UPPER_SNAKE_CASE and not a reserved/system name`);
      r.env = p.env;
      if (p.envAlt?.length) { for (const e of p.envAlt) if (!ENV_RE.test(e) || isReservedEnv(e)) bad(`${label}: env var "${e}" must be UPPER_SNAKE_CASE and not a reserved/system name`); r.envAlt = p.envAlt.slice(0, 4); }
    } else {
      if (typeof p.value !== 'string' || p.value.length > 500) bad(`${label}: needs a secret env var or a fixed value`);
      r.value = p.value;
    }
    return r;
  }
  const headerName = (n, label) => { if (!HEADER_RE.test(n ?? '') || BLOCKED_HEADERS.has(n.toLowerCase())) bad(`${label}: "${n}" is not an allowed header name`); return n; };
  const int = (v, lo, hi, label) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) bad(`${label} must be a whole number from ${lo} to ${hi}`); return n; };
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
      o.auth = out;
    }
    for (const k of ['query', 'headers']) {
      if (r[k] === undefined) continue;
      if (!Array.isArray(r[k]) || r[k].length > 20) bad(`"${k}" must be a list (max 20)`);
      o[k] = r[k].map((x, i) => { const c = cleanRef(x, { label: `${k} #${i + 1}` }); if (k === 'headers') headerName(c.name, 'Header'); return c; });
    }
    if (r.body !== undefined) {
      const type = r.body?.type ?? 'none';
      if (!['none', 'json', 'form'].includes(type)) bad('Body type must be none, json or form');
      const fields = r.body?.fields ?? [];
      if (!Array.isArray(fields) || fields.length > 30) bad('Body fields must be a list (max 30)');
      o.body = { type, fields: fields.map((x, i) => cleanRef(x, { label: `body field #${i + 1}` })) };
    }
    if (r.pagination !== undefined) {
      const p = r.pagination ?? {}, type = p.type ?? 'none';
      if (!PAGING.includes(type)) bad(`Pagination type must be one of ${PAGING.join(', ')}`);
      const out = { type };
      if (type !== 'none') {
        out.maxPages = p.maxPages === undefined ? 100 : int(p.maxPages, 1, 1000, 'Max pages');
        out.delayMs = p.delayMs === undefined ? 0 : int(p.delayMs, 0, 5000, 'Delay between pages');
        if (p.size !== undefined && p.size !== '' && p.size !== null) out.size = int(p.size, 1, 10000, 'Page size');
        if (p.sizeParam) { if (!PARAM_RE.test(p.sizeParam)) bad('Page-size parameter name is invalid'); out.sizeParam = p.sizeParam; }
      }
      if (type === 'page') { out.param = PARAM_RE.test(p.param ?? 'page') ? (p.param || 'page') : bad('Page parameter name is invalid'); out.start = p.start === undefined ? 1 : int(p.start, 0, 1_000_000, 'First page number'); }
      if (type === 'offset') out.param = PARAM_RE.test(p.param ?? 'offset') ? (p.param || 'offset') : bad('Offset parameter name is invalid');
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
      if (!Array.isArray(cfg.params) || cfg.params.length > 8) bad('"params" must be a list (max 8)');
      o.params = cfg.params.map((p) => {
        if (!NAME_RE.test(p?.name ?? '')) bad(`Parameter name "${p?.name}" is not a valid XML name`);
        const r = { name: p.name };
        if (p.env) { if (!ENV_RE.test(p.env) || isReservedEnv(p.env)) bad(`Env var "${p.env}" must be UPPER_SNAKE_CASE and not a reserved/system name`); r.env = p.env; }
        if (p.envAlt?.length) { for (const e of p.envAlt) if (!ENV_RE.test(e) || isReservedEnv(e)) bad(`Env var "${e}" must be UPPER_SNAKE_CASE and not a reserved/system name`); r.envAlt = p.envAlt; }
        if (p.value !== undefined && !p.env) r.value = String(p.value);
        if (!r.env && r.value === undefined) bad(`Parameter "${p.name}" needs an env var (secret) or a fixed value`);
        return r;
      });
    }
    if (cfg.rest !== undefined) o.rest = validateRest(cfg.rest, base.rest ?? {});
    if (cfg.cache?.ttlSeconds !== undefined) { const n = Number(cfg.cache.ttlSeconds); if (!Number.isInteger(n) || n < 0 || n > 86400) bad('Cache TTL must be 0-86400 seconds'); o.cache = { ...(base.cache ?? {}), ttlSeconds: n }; }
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
    if (cfg.notes !== undefined) { if (!Array.isArray(cfg.notes) || cfg.notes.some((n) => typeof n !== 'string')) bad('"notes" must be a list of text'); o.notes = cfg.notes.slice(0, 30); }
    return o;
  }

  function create(cfg) {
    if (!ID_RE.test(cfg?.id ?? '')) bad('Vendor id must be 2-41 characters: lower-case letters, digits, hyphens');
    if (fs.existsSync(dirOf(cfg.id))) throw new HubError(`Vendor "${cfg.id}" already exists`, 'exists', 409);
    const protocol = cfg.protocol ?? 'soap-1.1';
    if (!PROTOCOLS.includes(protocol)) bad(`Protocol must be one of ${PROTOCOLS.join(', ')}`);
    const PFX = (/^\d/.test(cfg.id) ? 'V_' : '') + cfg.id.toUpperCase().replace(/-/g, '_');
    const base = { id: cfg.id, name: cfg.id, status: 'unverified', protocol, endpoint: '', response: { recordPath: null }, fieldMap: {}, cache: { ttlSeconds: 900 }, timeoutSeconds: 120, notes: [] };
    if (protocol === 'soap-1.1') {
      Object.assign(base, { wsdl: '', soap: { namespace: 'http://tempuri.org/', operation: 'GetStock', soapAction: '', resultElement: '' },
        params: [{ name: 'username', env: `${PFX}_USERNAME` }, { name: 'password', env: `${PFX}_PASSWORD` }] });
    } else {
      base.rest = { method: 'GET', auth: { type: 'none' }, query: [], headers: [], body: { type: 'none', fields: [] }, pagination: { type: 'none' } };
      if (cfg.rest?.auth) { // default the secret variable names so the form only needs the auth type
        const a = { ...cfg.rest.auth };
        if (['bearer', 'header', 'query'].includes(a.type) && !a.secret) a.secret = { env: `${PFX}_${a.type === 'bearer' ? 'TOKEN' : 'API_KEY'}` };
        if (a.type === 'basic') { a.user ??= { env: `${PFX}_USERNAME` }; a.pass ??= { env: `${PFX}_PASSWORD` }; }
        cfg = { ...cfg, rest: { ...cfg.rest, auth: a } };
      }
    }
    const s = validate(cfg, base);
    if (!s.endpoint) bad('"endpoint" is required');
    if (protocol === 'soap-1.1') {
      if (!s.soap.soapAction) s.soap.soapAction = `${s.soap.namespace.replace(/\/?$/, '/')}${s.soap.operation}`;
      if (!s.soap.resultElement) s.soap.resultElement = `${s.soap.operation}Result`;
    }
    fs.mkdirSync(path.join(dirOf(s.id), 'source'), { recursive: true });
    saveConfig(s);
    const how = protocol === 'rest'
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
    fs.renameSync(dirOf(id), path.join(dest, `${id}-${now()}`));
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

  /** One entry point for "get me this vendor's rows", whatever the protocol. -> { format, rows, raw, pages, truncated } */
  async function acquire(s, override) {
    try { return await acquireRaw(s, override); }
    catch (e) { e.message = scrub(s, e.message); throw e; }
  }
  async function acquireRaw(s, override) {
    if (s.protocol === 'rest') {
      const vf = mkValueFor(override);
      assertCreds(s, vf);
      return fetchRest(s, vf, { fetchImpl });
    }
    if (s.protocol === 'soap-1.1') {
      const result = await callOp(s, s.soap.operation, paramValues(s, override));
      const p = parsePayload(result, { recordPath: s.response?.recordPath });
      return { format: p.format, rows: p.rows, raw: result, pages: 1, truncated: false };
    }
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
      return (await fetchRest(s, vf, { fetchImpl, firstPageOnly: true, lenient: true })).raw;
    }
    if (s.protocol === 'soap-1.1') return callOp(s, s.soap.operation, paramValues(s));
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
  function applyFieldMap(rows, map = {}, fields = []) {
    // Drop renames that would overwrite a column the vendor already has (or that two columns want the same name for).
    const have = new Set(fields), used = new Set();
    const entries = Object.entries(map).filter(([from, to]) => {
      if (from === to || (have.size && !have.has(from)) || (have.has(to) && !(to in map)) || used.has(to)) return false;
      used.add(to); return true;
    });
    if (!entries.length) return rows;
    return rows.map((r) => { const o = { ...r }; for (const [from, to] of entries) if (from in o) { o[to] = o[from]; delete o[from]; } return o; });
  }
  function view(s, snap) {
    const key = `${snap.fetchedAt}|${JSON.stringify(s.fieldMap ?? {})}`;
    let m = mappedMemo.get(s.id);
    if (m?.key !== key) { m = { key, items: applyFieldMap(snap.rows, s.fieldMap, snap.fields), fields: [] }; m.fields = fieldsOf(m.items); mappedMemo.set(s.id, m); }
    return { supplier: s.id, fetchedAt: snap.fetchedAt, format: snap.format, count: snap.count, rawFields: snap.fields, fields: m.fields, items: m.items };
  }

  async function refresh(id) {
    const s = get(id);
    const t0 = now();
    try {
      const r = await acquire(s);
      const snap = { supplier: id, fetchedAt: new Date(now()).toISOString(), format: r.format, count: r.rows.length, fields: fieldsOf(r.rows), pages: r.pages, truncated: r.truncated, rows: r.rows };
      writeSnapshot(id, snap);
      log({ kind: 'fetch', vendor: id, ok: true, detail: `${r.rows.length} items (${r.format}${r.pages > 1 ? `, ${r.pages} pages` : ''})${r.truncated ? ' - stopped at the page limit' : ''}`, ms: now() - t0 });
      return snap;
    } catch (e) {
      log({ kind: 'fetch', vendor: id, ok: false, detail: e.message, ms: now() - t0 });
      throw e;
    }
  }

  /** Cached stock: fresh snapshot if within TTL, else live fetch; falls back to a stale snapshot if the supplier is down. */
  async function getStock(id, { force = false } = {}) {
    const s = get(id);
    if (s.status === 'paused' || s.status === 'retired') throw new HubError(`${s.name} is ${s.status}`, 'vendor_disabled', 503);
    const ttl = (s.cache?.ttlSeconds ?? 900) * 1000;
    const snap = readSnapshot(id);
    if (snap && !force && now() - Date.parse(snap.fetchedAt) < ttl) return { ...view(s, snap), cache: 'hit' };
    if (!inflight.has(id)) inflight.set(id, refresh(id).finally(() => inflight.delete(id)));
    try {
      return { ...view(s, await inflight.get(id)), cache: 'miss' };
    } catch (e) {
      if (snap) return { ...view(s, snap), cache: 'stale', warning: 'The vendor could not be reached; serving the last good data', reason: e.message };
      throw e;
    }
  }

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
    const t0 = now();
    if (s.protocol === 'rest') {
      const vf = mkValueFor();
      assertCreds(s, vf);
      const page = firstPage(s);
      const request = { endpoint: s.endpoint, method: s.rest.method, preview: previewRequest(buildRequest(s, vf, { mask: true, page })) };
      let r;
      try { r = await fetchRest(s, vf, { fetchImpl, firstPageOnly: true, lenient: true }); }
      catch (e) { const m = scrub(s, e.message); log({ kind: 'console', vendor: id, ok: false, detail: m }); return { ok: false, request, ms: now() - t0, status: e.status, error: m }; }
      const raw = String(r.raw ?? '');
      log({ kind: 'console', vendor: id, ok: true, detail: `HTTP ${r.status}: ${raw.length} chars`, ms: now() - t0 });
      return { ok: true, request, ms: now() - t0, status: r.status, rawLength: raw.length, raw: raw.slice(0, 200_000), truncated: raw.length > 200_000,
        paged: (s.rest.pagination?.type ?? 'none') !== 'none', parsed: r.parseError ? { error: r.parseError } : { format: r.format, ...summarise(r.rows) } };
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
    try { result = await callOp(s, op, params); } catch (e) { const m = scrub(s, e.message); log({ kind: 'console', vendor: id, ok: false, detail: `${op}: ${m}` }); return { ok: false, request, ms: now() - t0, error: m }; }
    const raw = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    let parsed;
    try { const p = parsePayload(result, { recordPath: s.response?.recordPath }); parsed = { format: p.format, ...summarise(p.rows) }; } catch (e) { parsed = { error: e.message }; }
    log({ kind: 'console', vendor: id, ok: true, detail: `${op}: ${raw.length} chars`, ms: now() - t0 });
    return { ok: true, request, ms: now() - t0, rawLength: raw.length, raw: raw.slice(0, 200_000), truncated: raw.length > 200_000, parsed };
  }

  // ---------- auto-setup ----------
  const PAGE_SIZES = new Set([10, 20, 25, 30, 50, 100, 200, 250, 500, 1000]);
  async function autoSetup(id) {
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
              const renamed = s.params.map((p, i) => ({ ...p, name: w.params[i].name }));
              if (renamed.some((p, i) => p.name !== s.params[i].name)) changed.push('parameter names');
              patch.params = renamed;
            } else changed.push(`(WSDL lists ${w.params.length} parameters but ${s.params.length} are configured - left unchanged)`);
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
    let win = null, lastErr = '';
    for (const [n, combo] of combos.entries()) {
      try {
        const r = await acquire(s, new Map(refs.map((ref, i) => [ref, combo[i]])));
        if (!r.rows.length) { lastErr = 'Request accepted but the list was empty'; continue; }
        win = { combo, ...r };
        step(refs.length ? 'Log in' : 'Fetch', true, `${refs.length > 1 || combos.length > 1 ? `Attempt ${n + 1} of ${combos.length}: ` : ''}${r.rows.length} items (${r.format}${r.pages > 1 ? `, ${r.pages} pages` : ''})`);
        break;
      } catch (e) { lastErr = e.message; }
    }
    if (!win) { step('Log in', false, `${combos.length} credential combination(s) failed. Last response: ${lastErr}`); log({ kind: 'setup', vendor: id, ok: false, detail: lastErr }); return { ok: false, steps, summary: summary(s) }; }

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
    s = validate(next, s); saveConfig(s);
    step('Go live', true, next.status ? `${snap.count} items cached. Vendor marked live.` : `${snap.count} items cached. Status left as "${s.status}".`);
    log({ kind: 'setup', vendor: id, ok: true, detail: `live with ${snap.count} items` });
    return { ok: true, steps, summary: summary(s) };
  }

  return {
    list, get, summary, load, problems: getProblems, create, update, archive, readDocs, saveDocs, setCredential, inspect, fetchRaw,
    getStock, refresh: (id) => getStock(id, { force: true }), exportCsv, testCall, autoSetup, events: () => events, log,
    rawFields: (id) => readSnapshot(id)?.fields ?? [],
    suggest: (id) => suggestMapping((readSnapshot(id)?.fields) ?? []),
    sample: (id) => { const s = readSnapshot(id); return s ? s.rows.slice(0, 5) : []; },
  };
}
