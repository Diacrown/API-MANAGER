// Time-based one-time passwords (RFC 6238) for a second login step with an authenticator app. No dependencies.
import crypto from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function unbase32(s) {
  let bits = 0, value = 0; const out = [];
  for (const ch of String(s).toUpperCase().replace(/[\s=-]/g, '')) {
    const i = B32.indexOf(ch); if (i < 0) throw new Error('Not a valid secret');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const newSecret = () => base32(crypto.randomBytes(20));

export function code(secret, atMs = Date.now(), { step = 30, digits = 6 } = {}) {
  const counter = Math.floor(atMs / 1000 / step);
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}
/** Returns the time-step counter that matched (so a code can be used only once), or null. Accepts one step either side for clock drift. */
export function verify(secret, token, atMs = Date.now(), lastCounter = -1) {
  const t = String(token ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(t)) return null;
  const now = Math.floor(atMs / 1000 / 30);
  for (const d of [0, -1, 1]) {
    const c = now + d;
    if (c <= lastCounter) continue;
    const expect = code(secret, c * 30_000);
    if (crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(t))) return c;
  }
  return null;
}
export const otpauthUri = (secret, account, issuer = 'Diacrown Stock Hub') => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
