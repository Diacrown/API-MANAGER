// One HTTP server: public vendor API (/api, API-key protected) + admin console (/admin, password protected).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createHub, HubError } from './hub.js';
import { createAuth } from './auth.js';
import { createKeys } from './keys.js';
import { createAdmin } from './admin.js';
import { writeEnvVar } from './envfile.js';
import { createMonitor } from './monitor.js';
import { createFeed, QueryError } from './feed.js';
import { openApi, docsPage } from './openapi.js';
import { createAudit } from './audit.js';
import { createTwoFactorStore } from './twofactor.js';
import { createUsers } from './users.js';
import { createMedia } from './media.js';
import { createVault } from './vault.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
};

export function createServer({
  hub = createHub(), env = process.env,
  keys = createKeys({ file: path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'api-keys.json'), vaultSecret: process.env.KEY_VAULT_SECRET ?? '' }),
  envFile = env.ENV_FILE || path.join(ROOT, '.env'),
  monitor = createMonitor({ hub, env, envFile, file: path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'monitor.json') }),
  audit = createAudit({ file: path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'audit.log') }),
  feed = createFeed({ hub, file: path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'feed.json') }),
  twofactors = createTwoFactorStore({ dir: process.env.DATA_DIR || path.join(ROOT, 'data'), vaultSecret: process.env.KEY_VAULT_SECRET ?? '' }),
  twofactor = twofactors.for('owner'),
  users = createUsers({ file: path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'users.json') }),
  media = null,
} = {}) {
  if (!media) { // picture proxy: signed links, files cached under <data>/media
    const dataDir = process.env.DATA_DIR || path.join(ROOT, 'data');
    let signingKey = null;
    try { signingKey = createVault({ file: path.join(dataDir, 'media'), vaultSecret: process.env.KEY_VAULT_SECRET ?? '', label: 'diacrown-media' }).signingKey(); } catch { /* read-only data folder: the proxy stays off */ }
    media = createMedia({ feed, dir: path.join(dataDir, 'media'), signingKey });
  }
  if (!media.enabled && feed.mediaMode() !== 'off') console.warn('Picture proxy is unavailable (the data folder is not writable): picture links are left OUT of the public feed rather than exposing vendor addresses.');
  const auth = createAuth({ password: env.ADMIN_PASSWORD });
  const admin = createAdmin({ hub, auth, keys, env, monitor, feed, audit, twofactor, twofactors, users, media, savePassword: (pw) => { if (envFile) writeEnvVar(envFile, 'ADMIN_PASSWORD', pw); env.ADMIN_PASSWORD = pw; } });
  // Per-key request limit (a runaway script or a leaked key cannot hammer the hub): API_RATE_LIMIT_PER_MINUTE, default 300, 0 = off.
  const rawLimit = String(env.API_RATE_LIMIT_PER_MINUTE ?? '').trim();
  const limitPerMin = rawLimit === '' ? 300 : /^\d{1,6}$/.test(rawLimit) ? Number(rawLimit) : (console.warn(`API_RATE_LIMIT_PER_MINUTE="${rawLimit}" is not a whole number - using 300`), 300);
  const windows = new Map(), mediaWindows = new Map(); // separate stores: a flood of picture requests must never wipe the API keys' counters
  const overLimit = (id, max = limitPerMin, store = windows) => {
    if (!max) return 0;
    const t = Date.now(), w = store.get(id);
    if (!w || t - w.start >= 60_000) {
      if (store.size > 5000) { for (const [k, v] of store) if (t - v.start >= 60_000) store.delete(k); } // forget expired windows first
      while (store.size > 5000) store.delete(store.keys().next().value); // still full: drop the oldest, never everything
      store.delete(id); store.set(id, { start: t, n: 1 }); return 0;
    }
    return ++w.n > max ? Math.max(1, Math.ceil((w.start + 60_000 - t) / 1000)) : 0;
  };
  const origins = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

  const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY, ...headers }); res.end(JSON.stringify(body)); };
  const tokenOf = (req) => req.headers['x-api-key'] || (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const legacyOk = (t) => { if (!env.DIACROWN_API_KEY || !t) return false; const a = Buffer.from(String(t)), b = Buffer.from(env.DIACROWN_API_KEY); return a.length === b.length && crypto.timingSafeEqual(a, b); };

  function serveStatic(res, file) {
    try { const body = fs.readFileSync(path.join(PUBLIC, file)); res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache', ...SECURITY }); res.end(body); }
    catch { send(res, 404, { error: 'not_found' }); }
  }

  const handle = async (req, res) => {
    let url;
    if (typeof req.url !== 'string' || !/^\/(?!\/)/.test(req.url)) return send(res, 400, { error: 'bad_request', message: 'Malformed request target' }); // "//host/path" would otherwise be read as a host plus a path that a proxy rule for /admin does not match
    try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, { error: 'bad_request', message: 'Malformed URL' }); }
    if (req.headers['x-forwarded-proto'] === 'https' || env.COOKIE_SECURE === '1' || /^https:/i.test(env.PUBLIC_BASE_URL ?? '')) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    if (url.pathname === '/') { res.writeHead(302, { Location: '/admin/' }); return res.end(); }
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (url.pathname.startsWith('/admin/api/')) { for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v); return admin(req, res, url); }
    if (url.pathname === '/admin' || url.pathname === '/admin/') return serveStatic(res, 'index.html');
    if (/^\/admin\/(app\.js|style\.css)$/.test(url.pathname)) return serveStatic(res, url.pathname.slice(7));

    // ---- public vendor API ----
    if (req.method === 'GET' && (url.pathname === '/api/openapi.json' || url.pathname === '/api/docs')) { // public: describes the API, contains nothing about vendors
      const spec = openApi({ baseUrl: env.PUBLIC_BASE_URL ?? '' });
      if (url.pathname === '/api/openapi.json') return send(res, 200, spec);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...SECURITY }); return res.end(docsPage(spec));
    }
    const cors = {};
    if (origins.includes(req.headers.origin)) { cors['Access-Control-Allow-Origin'] = req.headers.origin; cors.Vary = 'Origin'; cors['Access-Control-Allow-Headers'] = 'x-api-key, authorization'; }
    if (req.method === 'OPTIONS') return send(res, 204, {}, cors);
    if (req.method !== 'GET' && !(req.method === 'HEAD' && url.pathname.startsWith('/api/media/'))) return send(res, 405, { error: 'method_not_allowed' }, cors);
    try {
      let m;
      if ((m = url.pathname.match(/^\/api\/media\/([^/]+)\/(image|video|certificate)$/))) { // public, but only for links the hub itself signed
        const ipKey = `media|${env.TRUST_PROXY === '1' && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').pop().trim() : req.socket.remoteAddress}`;
        const wait = overLimit(ipKey, 1200, mediaWindows);
        if (wait) return send(res, 429, { error: 'rate_limited', message: `Too many requests - wait ${wait} seconds` }, { 'Retry-After': String(wait) });
        return media.serve(req, res, m[1], m[2], url.searchParams.get('s'), (status, body, headers = {}) => send(res, status, body, headers));
      }
      const vendor = (m = url.pathname.match(/^\/api\/(?:stock|suppliers)\/([\w-]+)$/)) ? m[1] : null;
      let scope = ['*'];
      if (url.pathname.startsWith('/api/')) {
        const t = tokenOf(req);
        if (!legacyOk(t)) {
          const rec = keys.lookup(t);
          if (!rec) {
            const none = !keys.count() && !env.DIACROWN_API_KEY;
            return send(res, 401, { error: 'unauthorized', message: none ? 'No API keys exist yet - create one in the admin console' : 'A valid x-api-key header is required' }, cors);
          }
          if (rec.feedOnly && url.pathname !== '/api/stock' && url.pathname !== '/api/changes') return send(res, 403, { error: 'forbidden', message: 'This API key can only use the combined feed (/api/stock and /api/changes)' }, cors); // such keys never see vendor names or per-vendor lists
          if (vendor && !keys.allows(rec, vendor)) return send(res, 403, { error: 'forbidden', message: 'This API key is not allowed to access that vendor' }, cors);
          scope = rec.vendors;
          const wait = overLimit(rec.id ?? rec.hash ?? 'key');
          if (wait) return send(res, 429, { error: 'rate_limited', message: `Too many requests - wait ${wait} seconds` }, { ...cors, 'Retry-After': String(wait) });
        } else {
          const wait = overLimit('legacy');
          if (wait) return send(res, 429, { error: 'rate_limited', message: `Too many requests - wait ${wait} seconds` }, { ...cors, 'Retry-After': String(wait) });
        }
      }
      const mode = feed.mediaMode(), base = env.PUBLIC_BASE_URL ? env.PUBLIC_BASE_URL.replace(/\/$/, '') : '';
      if (url.pathname === '/api/stock') { const r = feed.query(scope, url.searchParams); return send(res, 200, { ...r, items: r.items.map((it) => media.rewrite(it, mode, base)) }, cors); }
      if (url.pathname === '/api/changes') { const r = feed.changes(scope, url.searchParams); return send(res, 200, { ...r, events: r.events.map((e) => ({ ...e, item: media.rewrite(e.item, mode, base) })) }, cors); }
      const publicInfo = ({ id, name, status, lastFetch }) => ({ id, name, status, lastFetch, stock: `/api/stock/${id}` });
      if (url.pathname === '/api/suppliers') return send(res, 200, { suppliers: hub.list().filter((v) => scope.includes('*') || scope.includes(v.id)).map(publicInfo) }, cors);
      if (vendor && url.pathname.startsWith('/api/suppliers/')) return send(res, 200, publicInfo(hub.summary(hub.get(vendor))), cors);
      if (vendor && url.pathname.startsWith('/api/stock/')) {
        const cur = feed.currencyFor(url.searchParams); // a bad ?currency= is refused before any vendor is called
        const snap = await hub.getStock(vendor, { force: url.searchParams.get('refresh') === '1', forPublic: true });
        const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') ?? '100', 10) || 100, 1), 1000);
        const offset = Math.max(parseInt(url.searchParams.get('offset') ?? '0', 10) || 0, 0);
        const { items, rawFields, reason, ...meta } = snap; // `reason` (upstream error detail) is for the admin console only
        return send(res, 200, { ...meta, ...feed.curInfo(cur), limit, offset, items: items.slice(offset, offset + limit).map((it) => feed.convertPrices(it, cur)) }, cors);
      }
      return send(res, 404, { error: 'not_found' }, cors);
    } catch (e) {
      if (e instanceof QueryError) return send(res, 400, { error: 'bad_request', message: e.message }, cors);
      // Never reveal upstream URLs, credential names or vendor error bodies to API-key holders: details live in the admin activity log.
      if (e instanceof HubError && ['unknown_supplier', 'vendor_disabled', 'invalid'].includes(e.code)) return send(res, e.status, { error: e.code, message: e.message }, cors);
      if (e instanceof HubError && ['missing_credentials', 'pricing_not_ready', 'no_data', 'upload_only'].includes(e.code)) return send(res, 503, { error: 'vendor_unavailable', message: 'This vendor is not configured yet' }, cors);
      return send(res, 502, { error: 'upstream_error', message: 'The vendor could not be reached or returned an error. Please try again later.' }, cors);
    }
  };

  // Last line of defence: whatever goes wrong inside a handler becomes a 500, never a dead process.
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error('Request failed:', e);
      if (!res.headersSent) { try { send(res, 500, { error: 'internal_error', message: 'Unexpected server error' }); } catch { res.destroy(); } }
      else res.end();
    });
  });
  server.feed = feed;
  server.monitor = monitor; // started by `serve`, not by tests
  return server;
}

