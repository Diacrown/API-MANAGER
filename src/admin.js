// Admin JSON API (cookie-authenticated, same-origin only). Mounted under /admin/api.
import { HubError } from './hub.js';
import { parseCookies } from './auth.js';
import { CANONICAL_FIELDS } from './mapping.js';
import { makeBackup } from './backup.js';
import { allowed, abilities } from './roles.js';
import { ROLES, UserError } from './users.js';

/** Raw file body (CSV or Excel), with a size cap. */
export const UPLOAD_LIMIT = 15_000_000; // a 15 MB CSV is roughly 150,000 stones and needs about 1 GB of memory to process
async function readFile(req, limit = UPLOAD_LIMIT) {
  let size = 0; const chunks = [];
  const tooBig = () => new HubError(`The file is larger than ${limit / 1_000_000} MB. Split it, or remove columns you do not need.`, 'too_large', 413);
  if (Number(req.headers['content-length']) > limit) throw tooBig(); // refuse before reading anything
  for await (const c of req) { size += c.length; if (size > limit) throw tooBig(); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readJson(req, limit = 1_000_000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw new HubError('Request too large', 'too_large', 413); chunks.push(c); }
  if (!chunks.length) return {};
  let v;
  try { v = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HubError('Body is not valid JSON', 'invalid', 400); }
  if (v === null || typeof v !== 'object') throw new HubError('The request body must be a JSON object', 'invalid', 400);
  return v;
}

const LOCAL_ADDR = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** True only for a direct browser on the same machine: loopback socket, no proxy headers, localhost Host header. */
export function isLocalRequest(req) {
  if (!LOCAL_ADDR.has(req.socket.remoteAddress)) return false;
  for (const h of ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip']) if (req.headers[h]) return false;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '');
}

export function createAdmin({ hub, auth, keys, env, monitor = null, feed = null, audit = null, twofactor = null, twofactors = null, users = null, media = null, savePassword = () => {} }) {
  const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
  const ipOf = (req) => (env.TRUST_PROXY === '1' && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').pop().trim() : req.socket.remoteAddress ?? '?');

  return async function handle(req, res, url) {
    const p = url.pathname.replace(/^\/admin\/api/, '') || '/';
    const ip = ipOf(req); // taken now: an aborted upload destroys the socket before the response finishes
    if (audit && (req.method !== 'GET' || p === '/login' || p === '/backup')) res.on('finish', () => { if ((res.statusCode !== 401 && res.statusCode !== 403) || p === '/login' || res.dcUser) audit.record({ ip, method: req.method, path: p.slice(0, 120), status: res.statusCode, ...(res.dcUser ? { user: res.dcUser } : {}), ...(res.dcTried ? { tried: res.dcTried } : {}) }); }); // actions, sign-ins and backup downloads; never request bodies. Unauthenticated noise is not kept, so it cannot push real entries out; a signed-in person's refused attempts are.
    const sessionCookie = (token) => `dc_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? '; Secure' : ''}`;
    const secure = req.headers['x-forwarded-proto'] === 'https' || env.COOKIE_SECURE === '1' || /^https:/i.test(env.PUBLIC_BASE_URL ?? '');
    try {
      if (p === '/status' && req.method === 'GET') return json(res, 200, { setupRequired: !auth.enabled });
      if (p === '/setup' && req.method === 'POST') {
        if (auth.enabled) throw new HubError('An admin password is already set', 'already_set', 409);
        if (twofactor?.enabled) throw new HubError('Two-factor login is on. Run "node src/cli.js reset-2fa" on the server first, or set ADMIN_PASSWORD in the environment.', 'two_factor_on', 409);
        if (env.PUBLIC_BASE_URL) throw new HubError('This hub is configured for public access (PUBLIC_BASE_URL is set): set ADMIN_PASSWORD in its environment instead of using browser setup.', 'setup_disabled', 403);
        if (!isLocalRequest(req)) throw new HubError('First-time setup is only allowed from the computer the hub runs on (open http://localhost:PORT/admin/ there), or set ADMIN_PASSWORD in the environment.', 'setup_local_only', 403);
        if (req.headers['x-requested-with'] !== 'diacrown') throw new HubError('Missing X-Requested-With header', 'csrf', 403);
        const pw = (await readJson(req)).password;
        if (typeof pw !== 'string' || pw.length < 12 || pw.length > 200) throw new HubError('Choose a password of at least 12 characters', 'weak_password', 400);
        savePassword(pw);
        const token = auth.setPassword(pw);
        return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token) });
      }
      if (p === '/login' && req.method === 'POST') {
        if (!auth.enabled) throw new HubError('ADMIN_PASSWORD is not configured', 'no_admin_password', 500);
        if (auth.throttled(ip)) throw new HubError('Too many failed attempts - wait 15 minutes', 'throttled', 429);
        const body = await readJson(req);
        const uname = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
        let token, who = null; // who: a team member, or null for the owner (the ADMIN_PASSWORD login)
        if (uname && uname !== 'owner') {
          res.dcTried = uname.slice(0, 32);
          who = users ? users.verify(uname, body.password, ip) : null; // an unknown name costs the same time as a wrong password
          if (!who) { auth.fail(ip); throw new HubError('Wrong username or password', 'unauthorized', 401); }
        } else if (twofactor?.enabled) {
          if (!auth.passwordOk(ip, body.password)) throw new HubError('Wrong password', 'unauthorized', 401);
        } else {
          if (!auth.canStart(ip)) throw new HubError('Too many sign-ins from this address - try again later', 'throttled', 429);
          token = auth.login(ip, body.password);
          if (!token) throw new HubError('Wrong password', 'unauthorized', 401);
        }
        if (!token) {
          const tf = who ? twofactors?.for(who.id) : twofactor;
          if (tf?.enabled) {
            if (body.code === undefined || body.code === '') throw new HubError('Enter the 6-digit code from your authenticator app (or a recovery code)', 'code_required', 401);
            const ok = tf.check(ip, body.code);
            if (ok === 'throttled') throw new HubError('Too many wrong codes - wait 15 minutes', 'throttled', 429);
            if (ok === 'unreadable') throw new HubError('The server cannot check authenticator codes right now (its two-factor data is unreadable). Use a recovery code, or ask whoever runs the server to run: node src/cli.js reset-2fa', 'two_factor_unreadable', 503);
            if (!ok) throw new HubError('That code is not right. Codes change every 30 seconds; check your phone\'s clock.', 'wrong_code', 401);
          }
          token = who ? auth.start(ip, who.id, who.sv) : auth.start(ip);
        }
        if (!token) throw new HubError('Too many sign-ins from this address - try again later', 'throttled', 429);
        res.dcUser = who ? who.username : 'owner';
        return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token) });
      }
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'diacrown') throw new HubError('Missing X-Requested-With header', 'csrf', 403);
      const sess = auth.verify(parseCookies(req.headers.cookie).dc_admin);
      if (!sess) throw new HubError('Sign in required', 'unauthorized', 401);
      let me, m;
      if (sess.uid === 'owner') me = { uid: 'owner', role: 'owner', username: 'owner', name: 'Owner' };
      else {
        const u = users?.get(sess.uid);
        if (!u || u.sv !== sess.sv) throw new HubError('Sign in required', 'unauthorized', 401); // removed, or their password or role changed since this session began
        me = { uid: u.id, role: u.role, username: u.username, name: u.name };
      }
      res.dcUser = me.username;
      if (!allowed(me.role, req.method, p)) throw new HubError(`Your role (${me.role}) is not allowed to do that`, 'forbidden', 403);
      const tf = me.uid === 'owner' ? twofactor : twofactors?.for(me.uid);
      const confirmPw = (given) => (me.uid === 'owner' ? auth.confirm(ip, given, null, 'owner') : auth.confirm(ip, given, (g) => users.passwordIs(me.uid, g), me.uid));
      const needPw = (given) => { const ok = confirmPw(given); if (ok === 'throttled') throw new HubError('Too many failed attempts - wait 15 minutes', 'throttled', 429); if (!ok) throw new HubError('Your password is not right', 'wrong_password', 403); };
      const ownerOnly = (why) => { if (me.role !== 'owner') throw new HubError(`Only the owner can ${why}`, 'forbidden', 403); };
      const notSelf = (uid, why) => { if (uid === me.uid) throw new HubError(`You cannot ${why} for yourself here - use the Security page (or ask the owner)`, 'invalid', 400); };
      const userErr = (e) => (e instanceof UserError ? new HubError(e.message, e.status === 404 ? 'not_found' : 'invalid', e.status) : e);
      if (p === '/logout' && req.method === 'POST') { auth.revoke(parseCookies(req.headers.cookie).dc_admin); return json(res, 200, { ok: true }, { 'Set-Cookie': 'dc_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); }

      if (p === '/me') return json(res, 200, { ok: true, baseUrl: env.PUBLIC_BASE_URL || null, canonicalFields: CANONICAL_FIELDS, envFileWritable: true, user: { username: me.username, name: me.name, role: me.role }, can: abilities(me.role), roles: ROLES });
      if (users && p === '/users' && req.method === 'GET') return json(res, 200, { users: users.list().map((u) => ({ ...u, self: u.id === me.uid, twoFactor: Boolean(twofactors?.for(u.id).enabled) })), roles: ROLES });
      if (users && p === '/users' && req.method === 'POST') {
        const b = await readJson(req); needPw(b.yourPassword);
        if (b.role === 'admin') ownerOnly('add an administrator');
        let u; try { u = users.create(b); } catch (e) { throw userErr(e); }
        hub.log({ kind: 'admin', ok: true, detail: `team member "${u.username}" added as ${u.role} by ${me.username}` });
        return json(res, 201, u);
      }
      if (users && (m = p.match(/^\/users\/([0-9a-f]{16})(?:\/(password|reset-2fa))?$/))) {
        const [, uid, act] = m;
        if (!act && req.method === 'PUT') {
          const b = await readJson(req); const before = users.get(uid);
          const changing = b.role !== undefined && before && b.role !== before.role;
          if (changing) notSelf(uid, 'change your role');
          if (changing && (before.role === 'admin' || b.role === 'admin')) ownerOnly('make or change an administrator');
          if (changing) needPw(b.yourPassword);
          let u; try { u = users.update(uid, b); } catch (e) { throw userErr(e); }
          hub.log({ kind: 'admin', ok: true, detail: `team member "${u.username}" is now ${u.role} (changed by ${me.username})` });
          return json(res, 200, u);
        }
        if (!act && req.method === 'DELETE') {
          const b = await readJson(req); const target = users.get(uid);
          notSelf(uid, 'remove your account');
          if (target?.role === 'admin') ownerOnly('remove an administrator');
          needPw(b.yourPassword);
          const gone = target?.username;
          try { users.remove(uid); } catch (e) { throw userErr(e); }
          twofactors?.remove(uid);
          hub.log({ kind: 'admin', ok: true, detail: `team member "${gone}" removed by ${me.username}` });
          return json(res, 200, { ok: true });
        }
        if (act === 'password' && req.method === 'POST') {
          const b = await readJson(req); const target = users.get(uid);
          notSelf(uid, 'reset your password');
          if (target?.role === 'admin') ownerOnly("reset an administrator's password");
          needPw(b.yourPassword);
          try { users.setPassword(uid, b.password); } catch (e) { throw userErr(e); }
          hub.log({ kind: 'admin', ok: true, detail: `password of "${users.get(uid).username}" reset by ${me.username}` });
          return json(res, 200, { ok: true });
        }
        if (act === 'reset-2fa' && req.method === 'POST') {
          const b = await readJson(req); const target = users.get(uid);
          if (!target) throw new HubError('No such user', 'not_found', 404);
          notSelf(uid, 'turn off two-factor');
          if (target.role === 'admin') ownerOnly("turn off an administrator's two-factor");
          needPw(b.yourPassword);
          twofactors?.remove(uid);
          hub.log({ kind: 'admin', ok: true, detail: `two-factor of "${users.get(uid).username}" turned off by ${me.username}` });
          return json(res, 200, { ok: true });
        }
      }
      if (users && p === '/account/password' && req.method === 'POST') {
        if (me.uid === 'owner') throw new HubError('The owner password is set with ADMIN_PASSWORD on the server.', 'invalid', 400);
        const b = await readJson(req); needPw(b.current);
        if (!auth.canStart(ip)) throw new HubError('Too many sign-ins from this address - try again later', 'throttled', 429);
        let sv; try { sv = users.setPassword(me.uid, b.password); } catch (e) { throw userErr(e); }
        auth.revoke(parseCookies(req.headers.cookie).dc_admin);
        hub.log({ kind: 'admin', ok: true, detail: `"${me.username}" changed their own password` });
        return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.renew(me.uid, sv)) });
      }
      if (p === '/vendors' && req.method === 'GET') { const vendors = hub.list(); return json(res, 200, { vendors, problems: hub.problems() }); }
      if (p === '/vendors' && req.method === 'POST') return json(res, 201, hub.create(await readJson(req)));
      if (p === '/pricing' && req.method === 'GET') return json(res, 200, hub.pricingOverview());
      if (p === '/pricing' && req.method === 'PUT') { hub.setPricing(await readJson(req)); return json(res, 200, hub.pricingOverview()); }
      if (p === '/fx' && req.method === 'GET') return json(res, 200, hub.rates());
      if (p === '/fx' && req.method === 'PUT') { const b = await readJson(req); return json(res, 200, hub.setRates(b, { force: b.force === true })); }
      if (p === '/fx/refresh' && req.method === 'POST') return json(res, 200, await hub.refreshRates());
      if (p === '/pricing/preview' && req.method === 'POST') return json(res, 200, { item: hub.previewMarkup(await readJson(req)) });
      if (p === '/events') return json(res, 200, { events: hub.events() });
      if (tf && p === '/2fa' && req.method === 'GET') return json(res, 200, tf.status());
      if (tf && p.startsWith('/2fa/') && req.method === 'POST') {
        const b = await readJson(req), ip = ipOf(req);
        const pwOk = () => needPw(b.password);
        const codeOk = () => { const ok = tf.check(ip, b.code); if (ok === 'throttled') throw new HubError('Too many wrong codes - wait 15 minutes', 'throttled', 429); if (ok === 'unreadable') throw new HubError('The server\'s two-factor data is unreadable. Run reset-2fa on the server.', 'two_factor_unreadable', 503); if (!ok) throw new HubError('That code is not right', 'wrong_code', 403); };
        if (p === '/2fa/begin') { pwOk(); try { return json(res, 200, tf.begin(me.uid === 'owner' ? 'admin' : me.username)); } catch (e) { throw new HubError(e.message, 'invalid', 409); } }
        if (p === '/2fa/enable') {
          let r; try { r = tf.enable(ip, b.code); } catch (e) { throw new HubError(e.message, 'invalid', 409); }
          if (r === 'throttled') throw new HubError('Too many wrong codes - wait 15 minutes', 'throttled', 429);
          if (!r) throw new HubError('That code is not right. Check that you entered the setup key exactly, and that your phone\'s clock is correct.', 'wrong_code', 403);
          hub.log({ kind: 'admin', ok: true, detail: `two-factor login turned on for ${me.username}` });
          return json(res, 200, r);
        }
        if (!tf.enabled) throw new HubError('Two-factor login is not on', 'invalid', 409);
        if (p === '/2fa/disable') { pwOk(); codeOk(); tf.disable(); hub.log({ kind: 'admin', ok: true, detail: `two-factor login turned off for ${me.username}` }); return json(res, 200, { ok: true }); }
        if (p === '/2fa/recovery') { pwOk(); codeOk(); return json(res, 200, { recoveryCodes: tf.newRecoveryCodes() }); }
      }
      if (audit && p === '/audit' && req.method === 'GET') return json(res, 200, { entries: audit.recent(300) });
      if (p === '/backup' && req.method === 'GET') {
        const { buffer, files, skipped } = makeBackup({ ...hub.paths() });
        hub.log({ kind: 'admin', ok: !skipped.length, detail: `settings backup downloaded (${files} files${skipped.length ? `; ${skipped.length} could not be included: ${skipped.slice(0, 5).join(', ')}` : ''})` });
        res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="diacrown-settings-${new Date().toISOString().slice(0, 10)}.tar.gz"`, 'Cache-Control': 'no-store' });
        return res.end(buffer);
      }
      if (feed && p === '/feed' && req.method === 'GET') return json(res, 200, { ...feed.overview(), media: media ? { enabled: media.enabled, ...(await media.stats()) } : null });
      if (feed && media && p === '/feed/media/clear' && req.method === 'POST') { await media.clear(); return json(res, 200, { ok: true }); }
      if (feed && p === '/feed/preview' && req.method === 'GET') { try { return json(res, 200, feed.query(['*'], url.searchParams)); } catch (e) { throw new HubError(e.message, 'invalid', 400); } }
      if (feed && p === '/feed/settings' && req.method === 'PUT') { try { feed.setSettings(await readJson(req)); } catch (e) { throw new HubError(e.message, 'invalid', 400); } return json(res, 200, feed.overview()); }
      if (feed && (m = p.match(/^\/feed\/alias\/([\w-]+)$/)) && req.method === 'PUT') { const b = await readJson(req); try { b && b.shuffle ? feed.reshuffleAlias(m[1]) : feed.setAlias(m[1], b?.alias); } catch (e) { throw new HubError(e.message, e.code ?? 'invalid', e.status ?? 400); } return json(res, 200, feed.overview()); }
      if (monitor && p === '/monitor' && req.method === 'GET') return json(res, 200, monitor.status());
      if (monitor && p === '/monitor/settings' && req.method === 'PUT') { try { monitor.setSettings(await readJson(req)); } catch (e) { throw new HubError(e.message, 'invalid', 400); } return json(res, 200, monitor.status()); }
      if (monitor && p === '/monitor/test' && req.method === 'POST') { const r = await monitor.notify({ level: 'test', title: 'Test alert', message: 'If you can read this, alerts are working.' }); return json(res, 200, { ...r, status: monitor.status() }); }
      if (monitor && (m = p.match(/^\/monitor\/channel\/([A-Z_]+)$/)) && req.method === 'PUT') { // alert channels are secrets: write-only
        const b = await readJson(req);
        try { monitor.setChannel(m[1], b && typeof b === 'object' ? b.value : ''); } catch (e) { throw new HubError(e.message, 'invalid', 400); }
        return json(res, 200, monitor.status());
      }
      if (p === '/keys' && req.method === 'GET') return json(res, 200, { keys: keys.list(), legacyEnvKey: Boolean(env.DIACROWN_API_KEY) });
      if (p === '/keys' && req.method === 'POST') { const b = await readJson(req); try { return json(res, 201, keys.create(b)); } catch (e) { throw new HubError(e.message, 'invalid', 400); } }
      if ((m = p.match(/^\/keys\/([\w-]+)\/reveal$/)) && req.method === 'POST') {
        const body = await readJson(req);
        needPw(body && typeof body === 'object' ? body.password : undefined); // 403, not 401: a typo must not sign you out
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
        if (sub === 'history' && get) return json(res, 200, { versions: hub.historyList(id) });
        if (sub === 'history' && req.method === 'POST') return json(res, 200, hub.historyRestore(id, (await readJson(req))?.at));
        if (sub === 'upload' && req.method === 'POST') return json(res, 200, hub.uploadStock(id, await readFile(req), { sheet: url.searchParams.get('sheet') || undefined }));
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
