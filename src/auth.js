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
  const revoked = new Map(); // sid -> expiry
  const issue = () => { const exp = String(now() + SESSION_MS), sid = crypto.randomBytes(12).toString('base64url'); return `${exp}.${sid}.${sign(`${exp}.${sid}`)}`; };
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
      const ok = password && crypto.timingSafeEqual(sha(String(given ?? '')), sha(password));
      if (!ok) { const f = fails.get(ip) ?? { count: 0 }; fails.set(ip, { count: f.count + 1, until: now() + 15 * 60_000 }); capFails(); return null; }
      fails.delete(ip);
      return issue();
    },
    /** Password only (used when a second step follows). Counts failures; does NOT start a session. Returns true or false (false also while locked out). */
    passwordOk(ip, given) {
      prune();
      if (this.throttled(ip)) return false;
      const ok = Boolean(password) && crypto.timingSafeEqual(sha(String(given ?? '')), sha(password));
      if (!ok) { const f = fails.get(ip) ?? { count: 0 }; fails.set(ip, { count: f.count + 1, until: now() + 15 * 60_000 }); capFails(); }
      return ok;
    },
    /** Everything was checked: clear the failure count and start the session. */
    start(ip) { fails.delete(ip); return issue(); },
    /** Re-check the admin password for a sensitive action (shares the login throttle). Returns true, false, or 'throttled'. */
    confirm(ip, given) {
      prune();
      const bucket = `reveal|${ip}`; // separate from /login, so neither can lock the other out
      if (this.throttled(bucket)) return 'throttled';
      const ok = typeof given === 'string' && Boolean(password) && crypto.timingSafeEqual(sha(given), sha(password));
      if (!ok) { const f = fails.get(bucket) ?? { count: 0 }; fails.set(bucket, { count: f.count + 1, until: now() + 15 * 60_000 }); capFails(); return false; }
      fails.delete(bucket); return true;
    },
    verify(token) {
      if (!password || !token) return false;
      const [exp, sid, sig] = token.split('.');
      if (!exp || !sid || !sig) return false;
      const want = Buffer.from(sign(`${exp}.${sid}`)), got = Buffer.from(sig);
      return got.length === want.length && crypto.timingSafeEqual(got, want) && Number(exp) > now() && !revoked.has(sid);
    },
    /** Sign-out: the token stops working immediately, even if someone copied the cookie. */
    revoke(token) {
      const [exp, sid] = String(token ?? '').split('.');
      if (exp && sid && this.verify(token)) revoked.set(sid, Number(exp));
    },
  };
}

export const parseCookies = (h = '') => Object.fromEntries(h.split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
