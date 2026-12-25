// Who did what, kept on disk: every change made in the admin console, and every sign-in attempt. Bodies and secrets are never recorded, only the action and the address.
import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 5_000_000;
export function createAudit({ file, now = () => Date.now() }) {
  const recent = new Map(); // identical entries (same address, action and result) within a minute are kept once, so a flood cannot push real history out
  const append = (entry) => {
    const k = `${entry.ip}|${entry.user ?? ''}|${entry.tried ?? ''}|${entry.method}|${entry.path}|${entry.status}`, t = now();
    if (recent.has(k) && t - recent.get(k) < 60_000) return;
    if (recent.size > 500) recent.clear();
    recent.set(k, t);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.1`); } catch { /* no file yet */ }
      fs.appendFileSync(file, JSON.stringify({ at: new Date(now()).toISOString(), ...entry }) + '\n', { mode: 0o600 });
    } catch { /* the audit log must never break the console */ }
  };
  return {
    record: append,
    /** The newest entries first. */
    recent(limit = 200) {
      let text = '';
      for (const f of [file, `${file}.1`]) { try { text = fs.readFileSync(f, 'utf8') + '\n' + text; } catch { /* missing */ } if (text.split('\n').length > limit + 5) break; }
      const out = [];
      for (const line of text.split('\n').reverse()) { if (!line) continue; try { out.push(JSON.parse(line)); } catch { /* a torn line */ } if (out.length >= limit) break; }
      return out;
    },
  };
}
