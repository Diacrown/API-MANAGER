// API keys for Diacrown's own consumers (website, partners).
// Requests are checked against a SHA-256 hash. An AES-256-GCM encrypted copy is also kept (secret in <file>.secret, never in git) so the
// admin can show a key again after re-entering the admin password. Keys made before this existed cannot be shown.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function createKeys({ file, now = () => Date.now(), vaultSecret = '' }) {
  let data = { keys: [] };
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  };
  const secretFile = `${file}.secret`;
  // Where the encryption secret comes from: KEY_VAULT_SECRET (kept outside the data folder, strongest), else a 0600 file beside the key list.
  const fromEnv = vaultSecret ? crypto.createHash('sha256').update(`diacrown-key-vault:${vaultSecret}`).digest() : null;
  const readSecret = () => { try { const b = Buffer.from(fs.readFileSync(secretFile, 'utf8').trim(), 'hex'); return b.length === 32 ? b : null; } catch { return null; } };
  const secret = ({ create = false } = {}) => {
    if (fromEnv) return fromEnv;
    const have = readSecret(); if (have || !create) return have;
    try { // write to a temp file, then move it into place, so a half-written secret is never visible (a corrupt/empty one is replaced)
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${secretFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
      try { fs.linkSync(tmp, secretFile); } catch { if (!readSecret()) fs.renameSync(tmp, secretFile); } finally { fs.rmSync(tmp, { force: true }); }
    } catch {}
    return readSecret();
  };
  // The record id is bound in as associated data, so one key's encrypted copy cannot be moved onto another record.
  const seal = (text, id) => {
    const k = secret({ create: true }); if (!k) return undefined;
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
    c.setAAD(Buffer.from(id));
    const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  };
  const unseal = (enc, id) => {
    const k = secret(); if (!k) throw new Error('The key secret is missing');
    const b = Buffer.from(enc, 'base64'); if (b.length < 29) throw new Error('Stored copy is too short');
    const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(id)); d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  };
  const pub = ({ hash, enc, ...k }) => ({ ...k, revealable: Boolean(enc) });
  let lastSave = 0;
  return {
    count: () => data.keys.length,
    list: () => data.keys.map(pub),
    create({ label, vendors = ['*'], feedOnly = false }) {
      if (!label || typeof label !== 'string' || label.length > 80) throw new Error('A label (max 80 characters) is required');
      if (!Array.isArray(vendors) || !vendors.length || !vendors.every((v) => v === '*' || (typeof v === 'string' && /^[a-z0-9][a-z0-9-]{1,40}$/.test(v)))) throw new Error('"vendors" must be a list of vendor ids, or ["*"] for all vendors');
      if (typeof feedOnly !== 'boolean') throw new Error('"feedOnly" must be true or false');
      const key = `dk_${crypto.randomBytes(24).toString('hex')}`, id = crypto.randomUUID();
      const rec = { id, label: label.trim(), vendors: [...new Set(vendors)], ...(feedOnly ? { feedOnly: true } : {}), prefix: key.slice(0, 7), hash: sha(key), enc: seal(key, id), createdAt: new Date(now()).toISOString(), lastUsedAt: null };
      data.keys.push(rec); save();
      return { ...pub(rec), key };
    },
    /** The full key again (admin only). Throws code 'no_copy' for keys created before encrypted copies existed. */
    reveal(id) {
      const rec = data.keys.find((k) => k.id === id);
      if (!rec) return null;
      if (!rec.enc) { const e = new Error('This key was created before it could be shown again. Create a new key and revoke this one.'); e.code = 'no_copy'; throw e; }
      try { return unseal(rec.enc, rec.id); } catch { const e = new Error('The stored copy of this key cannot be read (the secret file was changed or deleted). Create a new key.'); e.code = 'no_copy'; throw e; }
    },
    revoke(id) {
      const n = data.keys.length;
      data.keys = data.keys.filter((k) => k.id !== id);
      if (data.keys.length === n) return false;
      save(); return true;
    },
    /** The key record for a token (or null). Records last use. */
    lookup(token) {
      if (!token || typeof token !== 'string') return null;
      const h = sha(token);
      const rec = data.keys.find((k) => k.hash === h);
      if (!rec) return null;
      rec.lastUsedAt = new Date(now()).toISOString();
      if (now() - lastSave > 60_000) { lastSave = now(); try { save(); } catch {} }
      return rec;
    },
    allows: (rec, vendorId) => rec.vendors.includes('*') || (Boolean(vendorId) && rec.vendors.includes(vendorId)),
    verify(token, vendorId) { const rec = this.lookup(token); return Boolean(rec && this.allows(rec, vendorId)); },
  };
}
