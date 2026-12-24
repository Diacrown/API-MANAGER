// Admin JSON API (cookie-authenticated, same-origin only). Mounted under /admin/api.
import { HubError } from './hub.js';
import { parseCookies } from './auth.js';
import { CANONICAL_FIELDS } from './mapping.js';

async function readJson(req, limit = 1_000_000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new HubError('Request too large', 'too_large', 413); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HubError('Body is not valid JSON', 'invalid', 400); }
}

const LOCAL_ADDR = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** True only for a direct browser on the same machine: loopback socket, no proxy headers, localhost Host header. */
export function isLocalRequest(req) {
  if (!LOCAL_ADDR.has(req.socket.remoteAddress)) return false;
  for (const h of ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip']) if (req.headers[h]) return false;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '');
}

export function createAdmin({ hub, auth, keys, env, savePassword = () => {} }) {
  const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
  const ipOf = (req) => (env.TRUST_PROXY === '1' && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').pop().trim() : req.socket.remoteAddress ?? '?');

  return async function handle(req, res, url) {
    const p = url.pathname.replace(/^\/admin\/api/, '') || '/';
    const secure = req.headers['x-forwarded-proto'] === 'https' || env.COOKIE_SECURE === '1' || /^https:/i.test(env.PUBLIC_BASE_URL ?? '');
    try {
      if (p === '/status' && req.method === 'GET') return json(res, 200, { setupRequired: !auth.enabled });
      if (p === '/setup' && req.method === 'POST') {
        if (auth.enabled) throw new HubError('An admin password is already set', 'already_set', 409);
        if (env.PUBLIC_BASE_URL) throw new HubError('This hub is configured for public access (PUBLIC_BASE_URL is set): set ADMIN_PASSWORD in its environment instead of using browser setup.', 'setup_disabled', 403);
        if (!isLocalRequest(req)) throw new HubError('First-time setup is only allowed from the computer the hub runs on (open http://localhost:PORT/admin/ there), or set ADMIN_PASSWORD in the environment.', 'setup_local_only', 403);
        if (req.headers['x-requested-with'] !== 'diacrown') throw new HubError('Missing X-Requested-With header', 'csrf', 403);
        const pw = (await readJson(req)).password;
        if (typeof pw !== 'string' || pw.length < 10 || pw.length > 200) throw new HubError('Choose a password of at least 10 characters', 'weak_password', 400);
        savePassword(pw);
        const token = auth.setPassword(pw);
        return json(res, 200, { ok: true }, { 'Set-Cookie': `dc_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? '; Secure' : ''}` });
      }
      if (p === '/login' && req.method === 'POST') {
        if (!auth.enabled) throw new HubError('ADMIN_PASSWORD is not configured', 'no_admin_password', 500);
        if (auth.throttled(ipOf(req))) throw new HubError('Too many failed attempts - wait 15 minutes', 'throttled', 429);
        const token = auth.login(ipOf(req), (await readJson(req)).password);
        if (!token) throw new HubError('Wrong password', 'unauthorized', 401);
        return json(res, 200, { ok: true }, { 'Set-Cookie': `dc_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? '; Secure' : ''}` });
      }
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'diacrown') throw new HubError('Missing X-Requested-With header', 'csrf', 403);
      if (!auth.verify(parseCookies(req.headers.cookie).dc_admin)) throw new HubError('Sign in required', 'unauthorized', 401);
      if (p === '/logout' && req.method === 'POST') { auth.revoke(parseCookies(req.headers.cookie).dc_admin); return json(res, 200, { ok: true }, { 'Set-Cookie': 'dc_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); }

      if (p === '/me') return json(res, 200, { ok: true, baseUrl: env.PUBLIC_BASE_URL || null, canonicalFields: CANONICAL_FIELDS, envFileWritable: true });
      if (p === '/vendors' && req.method === 'GET') { const vendors = hub.list(); return json(res, 200, { vendors, problems: hub.problems() }); }
      if (p === '/vendors' && req.method === 'POST') return json(res, 201, hub.create(await readJson(req)));
      if (p === '/pricing' && req.method === 'GET') return json(res, 200, hub.pricingOverview());
      if (p === '/pricing' && req.method === 'PUT') { hub.setPricing(await readJson(req)); return json(res, 200, hub.pricingOverview()); }
      if (p === '/pricing/preview' && req.method === 'POST') return json(res, 200, { item: hub.previewMarkup(await readJson(req)) });
      if (p === '/events') return json(res, 200, { events: hub.events() });
      if (p === '/keys' && req.method === 'GET') return json(res, 200, { keys: keys.list(), legacyEnvKey: Boolean(env.DIACROWN_API_KEY) });
      if (p === '/keys' && req.method === 'POST') { const b = await readJson(req); try { return json(res, 201, keys.create(b)); } catch (e) { throw new HubError(e.message, 'invalid', 400); } }
      let m;
      if ((m = p.match(/^\/keys\/([\w-]+)\/reveal$/)) && req.method === 'POST') {
        const body = await readJson(req);
        const ok = auth.confirm(ipOf(req), body && typeof body === 'object' ? body.password : undefined);
        if (ok === 'throttled') throw new HubError('Too many failed attempts - wait 15 minutes', 'throttled', 429);
        if (!ok) throw new HubError('Wrong admin password', 'wrong_password', 403); // 403, not 401: a typo must not sign you out
        let key;
        try { key = keys.reveal(m[1]); } catch (e) { throw new HubError(e.message, 'no_copy', 409); }
        if (key === null) throw new HubError('No such key', 'not_found', 404);
        hub.log({ kind: 'keys', ok: true, detail: `An API key was shown (${keys.list().find((k) => k.id === m[1])?.label ?? 'unknown'})` });
        return json(res, 200, { key });
      }
      if ((m = p.match(/^\/keys\/([\w-]+)$/)) && req.method === 'DELETE') { if (!keys.revoke(m[1])) throw new HubError('No such key', 'not_found', 404); return json(res, 200, { ok: true }); }

      if ((m = p.match(/^\/vendors\/([\w-]+)(?:\/([\w.-]+))?$/))) {
        const [, id, sub] = m;
        const get = req.method === 'GET';
        if (!sub) {
          if (get) return json(res, 200, { config: hub.get(id), summary: hub.summary(hub.get(id)), docs: hub.readDocs(id), suggested: hub.suggest(id), sample: hub.sample(id), rawFields: hub.rawFields(id) });
          if (req.method === 'PUT') return json(res, 200, hub.update(id, await readJson(req)));
          if (req.method === 'DELETE') { hub.archive(id); return json(res, 200, { ok: true }); }
        }
        if (sub === 'docs' && req.method === 'PUT') { hub.saveDocs(id, (await readJson(req)).text); return json(res, 200, { ok: true }); }
        if (sub === 'credentials' && req.method === 'PUT') { const b = await readJson(req); hub.setCredential(id, b.env, b.value); return json(res, 200, { ok: true, credentials: hub.summary(hub.get(id)).credentials }); }
        if (sub === 'inspect' && req.method === 'POST') return json(res, 200, await hub.inspect(id));
        if (sub === 'autosetup' && req.method === 'POST') return json(res, 200, await hub.autoSetup(id));
        if (sub === 'test' && req.method === 'POST') return json(res, 200, await hub.testCall(id, await readJson(req)));
        if (sub === 'refresh' && req.method === 'POST') {
          const r = await hub.refresh(id);
          if (r.cache === 'stale') throw new HubError(`Fetch failed: ${r.reason}`, 'upstream_error', 502);
          const { items, ...meta } = r; return json(res, 200, { ...meta, summary: hub.summary(hub.get(id)) });
        }
        if (sub === 'stock' && get) {
          const { items, ...meta } = await hub.getStock(id);
          const q = (url.searchParams.get('q') ?? '').toLowerCase();
          const qNum = /^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(q.trim()) ? Number(q) : null; // "1.50" finds the number 1.5, which is how the feed now shows what the vendor sent as "1.50"
          const rows = q ? items.filter((r) => Object.values(r).some((v) => (qNum !== null && v === qNum) || (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)).toLowerCase().includes(q))) : items;
          const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') ?? '50', 10) || 50, 1), 500);
          const offset = Math.max(parseInt(url.searchParams.get('offset') ?? '0', 10) || 0, 0);
          return json(res, 200, { ...meta, matches: rows.length, limit, offset, items: rows.slice(offset, offset + limit) });
        }
        if (sub === 'export.csv' && get) {
          const csv = hub.exportCsv(id); // may throw (no data yet): must happen BEFORE headers are sent
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${id}-stock.csv"`, 'Cache-Control': 'no-store' });
          return res.end(csv);
        }
      }
      throw new HubError('Not found', 'not_found', 404);
    } catch (e) {
      if (res.headersSent) return res.end();
      const status = e instanceof HubError ? e.status : 502;
      return json(res, status, { error: e.code ?? 'upstream_error', message: e.message });
    }
  };
}
