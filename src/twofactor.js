// Two-factor login for the admin console: an authenticator app (TOTP, RFC 6238) plus single-use recovery codes.
// The app secret is encrypted at rest; recovery codes are stored only as hashes. Wrong codes are throttled per address AND globally,
// because a 6-digit code is guessable by a distributed attacker who already knows the password.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newSecret, verify, otpauthUri } from './totp.js';
import { createVault } from './vault.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const RECOVERY_RE = /^[a-z2-9]{5}-[a-z2-9]{5}$/;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (0/o, 1/l/i)
const newRecoveryCode = () => { const pick = () => Array.from(crypto.randomBytes(5), (b) => ALPHABET[b % ALPHABET.length]).join(''); return `${pick()}-${pick()}`; };
const GLOBAL_MAX = 20, GLOBAL_WINDOW = 15 * 60_000, IP_MAX = 5;

export function createTwoFactor({ file, vaultFile = file, vaultSecret = '', now = () => Date.now() }) {
  const vault = createVault({ file: vaultFile, vaultSecret, label: 'diacrown-2fa' });
  let d = { enabled: false }, broken = false, seen = null; // seen: the file's modification time when we last read or wrote it
  const stamp = () => { try { return fs.statSync(file).mtimeMs; } catch (e) { return e.code === 'ENOENT' ? 0 : -1; } };
  /** Reads the file. A MISSING file means "not set up". An unreadable or damaged one means the hub cannot tell, so it fails CLOSED (still demands a code) rather than silently dropping to password-only. */
  const load = () => {
    seen = stamp(); broken = false; d = { enabled: false };
    if (seen === 0) return;
    try { d = JSON.parse(fs.readFileSync(file, 'utf8')); if (!d || typeof d !== 'object') throw new Error('not an object'); }
    catch (e) { broken = true; d = { enabled: false }; console.error(`Two-factor settings (${file}) cannot be read: ${e.message}. Sign-in is blocked until you run "node src/cli.js reset-2fa" on the server.`); }
  };
  /** Picks up changes made behind our back (for example the reset-2fa command run in another process). */
  const sync = () => { if (stamp() !== seen) load(); };
  const save = () => { // atomic: a crash mid-write must never leave a half file
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file); seen = stamp();
  };
  load();
  const fails = new Map(); let globalFails = [];
  const secretOf = () => vault.unseal(d.secret, '2fa-secret');
  const codesFresh = () => Array.from({ length: 8 }, newRecoveryCode);

  const throttled = (ip) => {
    globalFails = globalFails.filter((t) => now() - t < GLOBAL_WINDOW);
    const f = fails.get(ip);
    return globalFails.length >= GLOBAL_MAX || Boolean(f && f.count >= IP_MAX && now() < f.until);
  };
  const failed = (ip) => {
    globalFails.push(now());
    const old = fails.get(ip), f = old && now() < old.until ? old : { count: 0 }; // an old streak (lock expired) starts again from zero
    fails.set(ip, { count: f.count + 1, until: now() + 15 * 60_000 });
    while (fails.size > 5000) fails.delete(fails.keys().next().value);
  };

  return {
    get enabled() { sync(); return broken || Boolean(d.enabled && d.secret); },
    get broken() { sync(); return broken; },
    status() { sync(); return { enabled: broken || Boolean(d.enabled && d.secret), broken, recoveryLeft: d.enabled ? (d.recovery ?? []).length : 0, enabledAt: d.enabledAt ?? null }; },
    /** Step 1 of turning it on: a fresh secret to enter in the authenticator app. Nothing is enforced until a code from the app is confirmed. */
    begin(account = 'admin') {
      sync();
      if (this.enabled) throw new Error('Two-factor login is already on');
      const secret = newSecret();
      d = { enabled: false, pending: vault.seal(secret, '2fa-pending'), pendingAt: now() };
      save();
      return { secret, uri: otpauthUri(secret, account) };
    },
    /** Step 2: the first code from the app proves it is set up correctly. Returns the recovery codes (shown once). */
    enable(ip, token) {
      sync();
      if (broken) throw new Error('The two-factor settings on the server are damaged: run reset-2fa there first');
      if (!d.pending || now() - (d.pendingAt ?? 0) > 15 * 60_000) throw new Error('Start again: the setup key has expired');
      if (throttled(ip)) return 'throttled';
      const secret = vault.unseal(d.pending, '2fa-pending');
      const c = verify(secret, token, now());
      if (c === null) { failed(ip); return false; }
      fails.delete(ip);
      const codes = codesFresh();
      d = { enabled: true, secret: vault.seal(secret, '2fa-secret'), lastCounter: c, recovery: codes.map(sha), enabledAt: new Date(now()).toISOString() };
      save();
      return { recoveryCodes: codes };
    },
    /** Checks the second login step: an app code or a recovery code. Returns true, false, 'throttled', or 'unreadable' (the server's own 2FA data is damaged: nothing the user typed is at fault). */
    check(ip, given) {
      if (!this.enabled) return true;
      if (broken) return 'unreadable';
      if (throttled(ip)) return 'throttled';
      const t = String(given ?? '').trim().toLowerCase();
      if (RECOVERY_RE.test(t)) {
        const h = sha(t), i = (d.recovery ?? []).indexOf(h);
        if (i >= 0) { d.recovery.splice(i, 1); save(); fails.delete(ip); return true; }
        failed(ip); return false;
      }
      let secret;
      try { secret = secretOf(); } catch (e) { console.error(`Two-factor secret cannot be decrypted (${e.message}). Was ${file}.secret deleted or KEY_VAULT_SECRET changed? Recovery codes still work; otherwise run reset-2fa.`); return 'unreadable'; }
      const c = verify(secret, t, now(), d.lastCounter ?? -1);
      if (c === null) { failed(ip); return false; }
      d.lastCounter = c; save(); fails.delete(ip); // each code works once
      return true;
    },
    /** New recovery codes (the old ones stop working). The caller has already checked the password and a current code. */
    newRecoveryCodes() { sync(); const codes = codesFresh(); d.recovery = codes.map(sha); save(); return codes; },
    disable() { sync(); d = { enabled: false }; broken = false; save(); },
  };
}

/** One two-factor record per person: the owner's is data/2fa.json, a team member's is data/2fa-<id>.json. All share one encryption key. */
export function createTwoFactorStore({ dir, vaultSecret = '', now = () => Date.now() }) {
  const cache = new Map();
  const fileFor = (uid) => path.join(dir, uid === 'owner' ? '2fa.json' : `2fa-${uid}.json`);
  const valid = (uid) => uid === 'owner' || /^[0-9a-f]{16}$/.test(String(uid));
  return {
    for(uid) {
      if (!valid(uid)) throw new Error('bad user id');
      let tf = cache.get(uid);
      if (!tf) { tf = createTwoFactor({ file: fileFor(uid), vaultFile: path.join(dir, '2fa.json'), vaultSecret, now }); cache.set(uid, tf); }
      return tf;
    },
    /** Forget a person's two-factor record (their account was removed, or an administrator is helping them back in). */
    remove(uid) { if (!valid(uid)) return; cache.delete(uid); fs.rmSync(fileFor(uid), { force: true }); },
    /** Every file that belongs to this store (for the reset-2fa command). */
    files() { try { return fs.readdirSync(dir).filter((f) => /^2fa(-[0-9a-f]{16})?\.json$/.test(f)).map((f) => path.join(dir, f)); } catch { return []; } },
  };
}
