// Console users and roles. The owner (the ADMIN_PASSWORD login) always exists and is not stored here; everyone else is.
//   admin    everything, including users, backups, the audit log and alert channels
//   manager  runs the hub day to day: vendors, credentials, pricing, feed, API keys, refreshes, uploads (no users, backups, audit log, alert channels, key reveal)
//   uploader view everything non-sensitive and upload vendor stock files, nothing else
//   viewer   read-only
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ROLES = {
  admin: 'Everything, including users, backups, the activity history and alert settings',
  manager: 'Runs the hub: vendors, logins, pricing, feed, API keys, refreshes and uploads',
  uploader: 'Can look at everything harmless and upload vendors\' stock files, nothing else',
  viewer: 'Read-only: can look, cannot change anything',
};
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const RESERVED = new Set(['admin', 'owner', 'root', 'system', 'administrator']);
const COST = { N: 16384, r: 8, p: 1 };
const hash = (pw, salt = crypto.randomBytes(16)) => `scrypt$${salt.toString('base64')}$${crypto.scryptSync(pw, salt, 32, COST).toString('base64')}`;
const check = (pw, stored) => {
  const [alg, salt, want] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !want) return false;
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), 32, COST), w = Buffer.from(want, 'base64');
  return got.length === w.length && crypto.timingSafeEqual(got, w);
};
const DUMMY = hash('not-a-real-password'); // unknown usernames cost the same time as known ones

export class UserError extends Error { constructor(message, status = 400) { super(message); this.name = 'UserError'; this.status = status; } }

export function createUsers({ file, now = () => Date.now() }) {
  let data = { users: [] };
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(j.users)) data = { users: j.users.filter((u) => u && typeof u.id === 'string' && USERNAME_RE.test(u.username) && ROLES[u.role] && typeof u.hash === 'string') }; } catch { /* none yet */ }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  const fails = new Map(); // username -> [timestamps]: a distributed guesser is stopped per account too
  const known = new Map(); // username -> addresses that signed in successfully: a stranger's bad guesses cannot lock the real person out from where they usually work
  const locked = (u) => { const a = (fails.get(u) ?? []).filter((t) => now() - t < 15 * 60_000); fails.set(u, a); return a.length >= 20; };
  const pub = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, createdAt: u.createdAt });
  const policy = (pw, username) => {
    if (typeof pw !== 'string' || pw.length < 12) throw new UserError('A password needs at least 12 characters');
    if (new Set(pw).size < 6) throw new UserError('That password is too repetitive - use a longer phrase with different characters');
    if (pw.length > 200) throw new UserError('That password is too long (200 characters at most)');
    if (username && pw.toLowerCase().includes(username)) throw new UserError('The password must not contain the username');
  };
  const byId = (id) => data.users.find((u) => u.id === id);
  const need = (id) => { const u = byId(id); if (!u) throw new UserError('No such user', 404); return u; };

  return {
    count: () => data.users.length,
    list: () => data.users.map(pub),
    get: (id) => byId(id),
    public: pub,
    create({ username, name, role, password }) {
      const un = String(username ?? '').trim().toLowerCase();
      if (!USERNAME_RE.test(un)) throw new UserError('A username is 3-32 characters: lowercase letters, digits, dot, dash or underscore');
      if (RESERVED.has(un)) throw new UserError('That username is reserved');
      if (data.users.some((u) => u.username === un)) throw new UserError('That username is taken', 409);
      if (!ROLES[role]) throw new UserError(`Role must be one of ${Object.keys(ROLES).join(', ')}`);
      const nm = String(name ?? '').trim().slice(0, 80) || un;
      if (data.users.length >= 50) throw new UserError('At most 50 users');
      policy(password, un);
      const u = { id: crypto.randomBytes(8).toString('hex'), username: un, name: nm, role, hash: hash(password), sv: crypto.randomBytes(4).toString('hex'), createdAt: new Date(now()).toISOString() };
      data.users.push(u); save();
      return pub(u);
    },
    update(id, { role, name }) {
      const u = need(id);
      if (role !== undefined) { if (!ROLES[role]) throw new UserError(`Role must be one of ${Object.keys(ROLES).join(', ')}`); if (role !== u.role) { u.role = role; u.sv = crypto.randomBytes(4).toString('hex'); } }
      if (name !== undefined) u.name = String(name).trim().slice(0, 80) || u.username;
      save(); return pub(u);
    },
    /** Sets a new password and signs the user out everywhere (their old sessions stop working). */
    setPassword(id, password) { const u = need(id); policy(password, u.username); u.hash = hash(password); u.sv = crypto.randomBytes(4).toString('hex'); save(); return u.sv; },
    remove(id) { need(id); data.users = data.users.filter((u) => u.id !== id); save(); },
    /** The user record when username + password are right, else null. Never says which of the two was wrong. */
    verify(username, password, ip = '') {
      const un = String(username ?? '').trim().toLowerCase();
      const u = data.users.find((x) => x.username === un);
      if (locked(un) && !(ip && known.get(un)?.has(ip))) { check(String(password ?? ''), DUMMY); return null; }
      const ok = check(String(password ?? '').slice(0, 200), u ? u.hash : DUMMY);
      if (u && ok) {
        fails.delete(un);
        if (ip) { const s = known.get(un) ?? new Set(); s.add(ip); while (s.size > 10) s.delete(s.values().next().value); known.set(un, s); while (known.size > 500) known.delete(known.keys().next().value); }
        return u;
      }
      const a = fails.get(un) ?? []; a.push(now()); fails.set(un, a); while (fails.size > 2000) fails.delete(fails.keys().next().value);
      return null;
    },
    /** Re-checks a signed-in user's own password for a sensitive step (no lockout bookkeeping here: the caller throttles). */
    passwordIs(id, password) { const u = byId(id); return Boolean(u) && typeof password === 'string' && check(password.slice(0, 200), u.hash); },
    /** The user changes their own password; other sessions end, the caller gets the new session version. */
    changeOwn(id, current, password) { const u = need(id); if (!check(String(current ?? '').slice(0, 200), u.hash)) throw new UserError('Your current password is not right', 403); return this.setPassword(id, password); },
  };
}
