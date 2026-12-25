// Admin login: one password (ADMIN_PASSWORD), signed HttpOnly session cookie, revocable sessions, brute-force throttle.
import crypto from 'node:crypto';

const sha = (s) => crypto.createHash('sha256').update(s).digest();
const SESSION_MS = 12 * 3600 * 1000;

export function createAuth({ password, now = () => Date.now() }) {
  // Random per-process signing key (NOT derived from the password): a leaked cookie cannot be used to guess the password offline.
  // Consequence: everyone is signed out when the hub restarts.
  const secret = crypto.randomBytes(32);
  const sign = (p) => crypto.createHmac('sha256', secret).update(p).digest('base64url');
  const fails = new Map();
  const revoked = new Map(); // sid -> expiry. Never evicted before it expires: a signed-out cookie must stay dead.
  const starts = new Map(); // ip -> [timestamps] of sessions begun, so signing in and out in a loop cannot grow `revoked` without bound
  let ownerFails = []; const ownerKnown = new Set(); // owner: failures from anywhere, and the addresses that have signed in successfully
  const OWNER_LOCK = 20, WINDOW = 15 * 60_000, STARTS_PER_HOUR = 120, REVOKED_MAX = 200_000;
  const startOk = (ip) => {
    const t = now(), a = (starts.get(ip) ?? []).filter((x) => t - x < 3600_000);
    if (a.length >= STARTS_PER_HOUR || revoked.size >= REVOKED_MAX) { starts.set(ip, a); return false; }
    a.push(t); starts.set(ip, a); while (starts.size > 5000) starts.delete(starts.keys().next().value); return true;
  };
  const ownerLocked = (ip) => { ownerFails = ownerFails.filter((x) => now() - x < WINDOW); return ownerFails.length >= OWNER_LOCK && !ownerKnown.has(ip); };
  const ownerOk = (ip) => { ownerFails = []; ownerKnown.add(ip); while (ownerKnown.size > 20) ownerKnown.delete(ownerKnown.values().next().value); };
  const ownerBad = () => { ownerFails.push(now()); if (ownerFails.length > 1000) ownerFails.shift(); };
  // A session token says who it is for: exp.sid.uid.sv.signature. uid is 'owner' or a user id; sv is that user's session version, which changes
  // whenever their password or role changes, so those changes end their other sessions at once.
  const issue = (uid = 'owner', sv = '0') => { const exp = String(now() + SESSION_MS), sid = crypto.randomBytes(12).toString('base64url'), body = `${exp}.${sid}.${uid}.${sv}`; return `${body}.${sign(body)}`; };
  const capFails = () => { while (fails.size > 5000) fails.delete(fails.keys().next().value); }; // bounded memory even if someone varies their IP
  const prune = () => {
    for (const [k, f] of fails) if (now() >= f.until) fails.delete(k);
    for (const [k, exp] of revoked) if (now() >= exp) revoked.delete(k);
  };

  return {
    get enabled() { return Boolean(password); },
    /** First-run only: choose the admin password from the browser. Returns a session token. */
    setPassword(pw) { password = pw; return issue(); },
    throttled(ip) { const f = fails.get(ip); return Boolean(f && f.count >= 5 && now() < f.until); },
    login(ip, given) {
      prune();
      if (this.throttled(ip)) return null;
      const ok = password && !ownerLocked(ip) && crypto.timingSafeEqual(sha(String(given ?? '')), sha(password));
      if (!ok) { const f = fails.get(ip) ?? { count: 0 }; fails.set(ip, { count: f.count + 1, until: now() + 15 * 60_000 }); capFails(); ownerBad(); return null; }
      if (!startOk(ip)) return null;
      fails.delete(ip); ownerOk(ip);
      return issue();
    },
    /** Password only (used when a second step follows). Counts failures; does NOT start a session. Returns true or false (false also while locked out). */
    passwordOk(ip, given) {
      prune();
      if (this.throttled(ip)) return false;
      const ok = Boolean(password) && !ownerLocked(ip) && crypto.timingSafeEqual(sha(String(given ?? '')), sha(password));
      if (!ok) { const f = fails.get(ip) ?? { count: 0 }; fails.set(ip, { count: f.count + 1, until: now() + 15 * 60_000 }); capFails(); ownerBad(); }
      return ok;
    },
    /** Everything was checked: clear the failure count and start the session. A user id and session version make it that user's session. */
    start(ip, uid = 'owner', sv = '0') { if (!startOk(ip)) return null; fails.delete(ip); if (uid === 'owner') ownerOk(ip); return issue(uid, sv); },
    /** A new session for someone already signed in (after they change their own password). Does not touch the throttle. */
    renew(uid, sv) { return issue(uid, sv); },
    /** Whether this address may begin another session right now (callers use it to answer 429 instead of a token). */
    canStart(ip) { return (starts.get(ip) ?? []).filter((x) => now() - x < 3600_000).length < STARTS_PER_HOUR && revoked.size < REVOKED_MAX; },
    /** A wrong username/password for a team member counts against the address, exactly like a wrong owner password. */
    fail(ip) { prune(); const f = fails.get(ip) ?? { count: 0 }; fails.set(ip, { count: f.count + 1, until: now() + 15 * 60_000 }); capFails(); },
    /** Re-check a password for a sensitive action (own throttle bucket). `check` replaces the owner-password test, e.g. for a team member's own password. Returns true, false, or 'throttled'. */
    confirm(ip, given, check = null, who = 'owner') {
      prune();
      const bucket = `confirm|${who}|${ip}`; // per person and address: separate from /login, and one person's typos cannot block another's
      if (this.throttled(bucket)) return 'throttled';
      const ok = typeof given === 'string' && (check ? Boolean(check(given)) : Boolean(password) && crypto.timingSafeEqual(sha(given), sha(password)));
      if (!ok) { const f = fails.get(bucket) ?? { count: 0 }; fails.set(bucket, { count: f.count + 1, until: now() + 15 * 60_000 }); capFails(); return false; }
      fails.delete(bucket); return true;
    },
    verify(token) {
      if (!password || !token) return false;
      const parts = token.split('.');
      if (parts.length !== 5) return false;
      const [exp, sid, uid, sv, sig] = parts;
      if (!exp || !sid || !uid || !sv || !sig) return false;
      const want = Buffer.from(sign(`${exp}.${sid}.${uid}.${sv}`)), got = Buffer.from(sig);
      return got.length === want.length && crypto.timingSafeEqual(got, want) && Number(exp) > now() && !revoked.has(sid) ? { uid, sv, sid } : false;
    },
    /** Sign-out: the token stops working immediately, even if someone copied the cookie. */
    revoke(token) {
      const [exp, sid] = String(token ?? '').split('.');
      if (exp && sid && this.verify(token)) revoked.set(sid, Number(exp));
    },
  };
}

export const parseCookies = (h = '') => Object.fromEntries(h.split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
