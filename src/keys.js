// API keys for Diacrown's own consumers (website, partners). Only SHA-256 hashes are stored; the key is shown once.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function createKeys({ file, now = () => Date.now() }) {
  let data = { keys: [] };
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  };
  const pub = ({ hash, ...k }) => k;
  let lastSave = 0;
  return {
    count: () => data.keys.length,
    list: () => data.keys.map(pub),
    create({ label, vendors = ['*'] }) {
      if (!label || typeof label !== 'string' || label.length > 80) throw new Error('A label (max 80 characters) is required');
      if (!Array.isArray(vendors) || !vendors.length || !vendors.every((v) => v === '*' || (typeof v === 'string' && /^[a-z0-9][a-z0-9-]{1,40}$/.test(v)))) throw new Error('"vendors" must be a list of vendor ids, or ["*"] for all vendors');
      const key = `dk_${crypto.randomBytes(24).toString('hex')}`;
      const rec = { id: crypto.randomUUID(), label: label.trim(), vendors: [...new Set(vendors)], prefix: key.slice(0, 7), hash: sha(key), createdAt: new Date(now()).toISOString(), lastUsedAt: null };
      data.keys.push(rec); save();
      return { ...pub(rec), key };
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
