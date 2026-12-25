// A small encrypted-at-rest helper (AES-256-GCM). The key is KEY_VAULT_SECRET (kept outside the data folder, strongest) or a random 0600 file beside the data file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function createVault({ file, vaultSecret = '', label = 'diacrown-vault' }) {
  const secretFile = `${file}.secret`;
  const fromEnv = vaultSecret ? crypto.createHash('sha256').update(`${label}:${vaultSecret}`).digest() : null;
  const read = () => { try { const b = Buffer.from(fs.readFileSync(secretFile, 'utf8').trim(), 'hex'); return b.length === 32 ? b : null; } catch { return null; } };
  const key = ({ create = false } = {}) => {
    if (fromEnv) return fromEnv;
    const have = read(); if (have || !create) return have;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${secretFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
      try { fs.linkSync(tmp, secretFile); } catch { if (!read()) fs.renameSync(tmp, secretFile); } finally { fs.rmSync(tmp, { force: true }); }
    } catch { /* reported below as a missing key */ }
    return read();
  };
  return {
    seal(text, aad) {
      const k = key({ create: true }); if (!k) throw new Error('Could not create the encryption secret next to the data file');
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
      c.setAAD(Buffer.from(aad));
      const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
    },
    unseal(enc, aad) {
      const k = key(); if (!k) throw new Error('The encryption secret is missing');
      const b = Buffer.from(enc, 'base64'); if (b.length < 29) throw new Error('Stored value is too short');
      const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12), { authTagLength: 16 });
      d.setAAD(Buffer.from(aad)); d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    },
    /** 32 stable random bytes for signing (created on first use). */
    signingKey: () => key({ create: true }),
  };
}
