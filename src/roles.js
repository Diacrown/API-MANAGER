// What each console role may do. One table, one function: admin.js asks it before running any route, so no route can forget to check.
// Roles, most to least powerful: owner (the ADMIN_PASSWORD login, always exists) > admin > manager > uploader > viewer.

/** Only owner and admin: people, the activity history, settings backups (they list every vendor and margin), alert channels and showing a full API key. */
const ADMIN_ONLY = [/^\/users(\/|$)/, /^\/audit$/, /^\/backup$/, /^\/monitor\/channel\//, /^\/keys\/[\w-]+\/reveal$/];
/** Reads that can expose old secrets or key details: manager and above. */
const MANAGER_READ = [/^\/keys$/, /^\/vendors\/[\w-]+\/history$/];
/** Open to everyone signed in: who am I, sign out, my own two-factor and password. */
const SELF = [['GET', /^\/me$/], ['POST', /^\/logout$/], ['GET', /^\/2fa$/], ['POST', /^\/2fa\/(begin|enable|disable|recovery)$/], ['POST', /^\/account\/password$/]];
const ROLE_NAMES = new Set(['owner', 'admin', 'manager', 'uploader', 'viewer']);

const any = (list, p) => list.some((re) => re.test(p));

/** True when `role` may run `method` on admin-API path `p` (path without the /admin/api prefix). */
export function allowed(role, method, p) {
  if (!ROLE_NAMES.has(role)) return false; // a role this code does not know (a damaged or hand-edited users file) gets nothing
  if (SELF.some(([m, re]) => m === method && re.test(p))) return true;
  if (role === 'owner' || role === 'admin') return true;
  if (any(ADMIN_ONLY, p)) return false;
  if (role === 'manager') return true;
  // uploader and viewer
  if (method === 'GET' || method === 'HEAD') return !any(MANAGER_READ, p);
  if (role === 'uploader' && method === 'POST' && /^\/vendors\/[\w-]+\/upload$/.test(p)) return true;
  return false;
}

/** What the console needs to know to hide buttons that would only produce an error. */
export function abilities(role) {
  const ok = (m, p) => allowed(role, m, p);
  return {
    write: ok('POST', '/vendors'),            // manager and up
    upload: ok('POST', '/vendors/x/upload'),  // uploader and up
    users: ok('GET', '/users'),
    audit: ok('GET', '/audit'),
    backup: ok('GET', '/backup'),
    reveal: ok('POST', '/keys/x/reveal'),
    keys: ok('GET', '/keys'),
    history: ok('GET', '/vendors/x/history'),
    channels: ok('PUT', '/monitor/channel/X'),
  };
}
