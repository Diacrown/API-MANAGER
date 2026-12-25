// Background refresh + alerts: keeps every live vendor's stock fresh on a schedule, and tells you (webhook / Telegram) when something goes wrong.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import net from 'node:net';
import https from 'node:https';
import { writeEnvVar } from './envfile.js';

export const CHANNELS = {
  ALERT_WEBHOOK_URL: { label: 'Webhook URL (Slack, Teams, Make, Zapier ...)', check: (v) => { safeWebhook(v); } },
  TELEGRAM_BOT_TOKEN: { label: 'Telegram bot token', check: (v) => { if (!/^\d{6,12}:[A-Za-z0-9_-]{30,50}$/.test(v)) throw new Error('That does not look like a Telegram bot token (123456789:ABC...)'); } },
  TELEGRAM_CHAT_ID: { label: 'Telegram chat id', check: (v) => { if (!/^(-?\d{3,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/.test(v)) throw new Error('A Telegram chat id is a number such as 123456789 or -1001234567890, or @channelname'); } },
};
const DEFAULTS = { failures: 3, dropPct: 30, minStones: 20 };
const MAX_ALERTS = 100;

/** Webhook addresses must be https and must not point at this machine or a private / link-local address (such as the cloud metadata service). */
export function safeWebhook(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error('The webhook address is not a valid URL'); }
  if (u.protocol !== 'https:') throw new Error('The webhook address must start with https://');
  if (u.username || u.password) throw new Error('Put no username or password inside the webhook address');
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local') || !h.includes('.') || h.startsWith('[')) throw new Error('The webhook address must be a public website');
  if (net.isIP(h) && isPrivateIp(h)) throw new Error('The webhook address must be a public website');
  return u;
}

// Everything that is not an ordinary public internet address: private, loopback, link-local (cloud metadata), carrier-grade NAT, documentation, benchmarking, multicast and reserved ranges.
const BLOCK4 = new net.BlockList(), BLOCK6 = new net.BlockList(); // kept apart: Node checks an IPv4 address against IPv4-mapped IPv6 rules too
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) BLOCK4.addSubnet(a, p, 'ipv4');
// IPv6: only global unicast (2000::/3) is allowed, minus Teredo, documentation and 6to4. This excludes ::1, fc00::/7, fe80::/10, ::ffff:v4-mapped, NAT64 and the rest.
for (const [a, p] of [['::', 3], ['4000::', 2], ['8000::', 1], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16]]) BLOCK6.addSubnet(a, p, 'ipv6');
/** True for anything that is not a plain public address (and for text that is not an address at all). */
export function isPrivateIp(ip) {
  const s = String(ip).replace(/%.*$/, '').replace(/^\[|\]$/g, '');
  const fam = net.isIP(s);
  return !fam || (fam === 4 ? BLOCK4.check(s, 'ipv4') : BLOCK6.check(s, 'ipv6'));
}
/** A DNS lookup for net/tls that refuses private results. Used for the connection itself, so there is no gap between the check and the connect (DNS rebinding). */
export const checkedLookup = (lookup = dns.lookup) => (host, opts, cb) => {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs?.length || addrs.some((a) => isPrivateIp(a.address))) return cb(new Error('That address must resolve to a public website'));
    return opts.all ? cb(null, addrs) : cb(null, addrs[0].address, addrs[0].family);
  });
};
/** POSTs JSON to a webhook: https only, public addresses only, no redirects, short timeout. */
export function guardedPost(url, body, { timeoutMs = 10_000, lookup } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = safeWebhook(url); } catch (e) { return reject(e); }
    const data = JSON.stringify(body);
    const req = https.request(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, lookup: checkedLookup(lookup), agent: false, timeout: timeoutMs }, (res) => {
      res.resume();
      res.statusCode >= 200 && res.statusCode < 300 ? resolve() : reject(new Error(`HTTP ${res.statusCode}`));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(data);
  });
}

/** Uptime and average speed over the last 100 scheduled refreshes. */
function health(history = []) {
  const h = history.slice(-100);
  if (!h.length) return { uptimePct: null, avgMs: null, runs: 0 };
  const good = h.filter((x) => x.ok);
  return { uptimePct: Math.round((good.length / h.length) * 1000) / 10, avgMs: good.length ? Math.round(good.reduce((n, x) => n + x.ms, 0) / good.length) : null, runs: h.length };
}

export function createMonitor({ hub, env = process.env, envFile, file, fetchImpl = globalThis.fetch, webhookPost = guardedPost, now = () => Date.now(), tickMs = 30_000 } = {}) {
  let state = { vendors: Object.create(null), alerts: [], settings: { ...DEFAULTS } };
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); state = { vendors: Object.assign(Object.create(null), j.vendors ?? {}), alerts: Array.isArray(j.alerts) ? j.alerts : [], settings: { ...DEFAULTS, ...(j.settings ?? {}) } }; } catch { /* first run */ }
  const save = () => {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(state, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); } catch { /* monitoring must never crash the hub */ }
  };
  const secretsNow = () => Object.keys(CHANNELS).map((k) => env[k]).filter((v) => typeof v === 'string' && v.length >= 4);
  const clean = (text) => { let t = String(text ?? ''); for (const s of secretsNow()) t = t.split(s).join('[hidden]').split(encodeURIComponent(s)).join('[hidden]'); return t.slice(0, 400); };
  const channelsOn = () => ({ webhook: Boolean(env.ALERT_WEBHOOK_URL), telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), telegramToken: Boolean(env.TELEGRAM_BOT_TOKEN), telegramChat: Boolean(env.TELEGRAM_CHAT_ID) });

  async function post(url, body) {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }
  /** Sends one alert to every configured channel; failures are recorded, never thrown. */
  async function notify({ level = 'warn', vendor = null, title, message }) {
    const text = `${level === 'ok' ? '✅' : level === 'test' ? '🔔' : '⚠️'} Diacrown Stock Hub: ${title}${message ? `\n${message}` : ''}`;
    const sent = [], errors = [];
    const jobs = [];
    if (env.ALERT_WEBHOOK_URL) jobs.push(['webhook', async () => { await webhookPost(env.ALERT_WEBHOOK_URL, { text, level, vendor, title, message, at: new Date(now()).toISOString() }); }]);
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) jobs.push(['telegram', async () => post(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, { chat_id: env.TELEGRAM_CHAT_ID, text })]);
    await Promise.all(jobs.map(async ([name, fn]) => { try { await fn(); sent.push(name); } catch (e) { errors.push(`${name}: ${clean(e.message)}`); } }));
    const rec = { at: new Date(now()).toISOString(), level, vendor, title, message: clean(message), sent, errors };
    state.alerts.unshift(rec); state.alerts.length = Math.min(state.alerts.length, MAX_ALERTS);
    hub.log({ kind: 'alert', vendor: vendor ?? undefined, ok: level === 'ok' || level === 'test', detail: `${title}${sent.length ? ` (sent: ${sent.join(', ')})` : jobs.length ? ' (could not be delivered)' : ' (no alert channel set up)'}` });
    save();
    return rec;
  }

  let running = false;
  async function refreshOne(v, st) {
    const t = now();
    st.lastRun = t;
    let ok = false, count = 0, error = '', gated = false;
    try {
      const r = await hub.refresh(v.id);
      if (r.cache === 'stale') { if (r.reasonCode === 'rate_limited') gated = true; else error = r.reason || r.warning || 'The vendor could not be reached'; }
      else { ok = true; count = r.count; }
    } catch (e) { if (e.code === 'rate_limited') gated = true; else error = e.message; }
    if (gated) { st.nextDue = now() + 60_000; return; } // the vendor's own request limit has not opened yet: not a failure, look again in a minute
    const end = now();
    const h = (st.history ??= []); h.push({ t, ok, ms: Math.max(0, end - t) }); if (h.length > 200) h.splice(0, h.length - 200);
    const every = Math.max(v.schedule.everyMinutes * 60_000, (v.rateLimitSeconds ?? 0) * 1000); // never faster than the vendor allows
    if (ok) {
      const prev = st.lastCount;
      st.lastOk = t; st.lastError = ''; const wasDown = st.down; st.failures = 0; st.down = false; st.lastCount = count; st.nextDue = end + every;
      if (wasDown) await notify({ level: 'ok', vendor: v.id, title: `${v.name} is back`, message: `Refreshed again with ${count.toLocaleString()} stones.` });
      if (typeof prev === 'number' && prev >= state.settings.minStones && count < prev * (1 - state.settings.dropPct / 100)) {
        await notify({ level: 'warn', vendor: v.id, title: `${v.name}: stock dropped`, message: `${prev.toLocaleString()} stones before, ${count.toLocaleString()} now (more than ${state.settings.dropPct}% fewer). The vendor may have sent a partial list.` });
      }
    } else {
      st.failures = (st.failures ?? 0) + 1; st.lastError = clean(error); st.nextDue = end + Math.min(every, 10 * 60_000);
      if (st.failures >= state.settings.failures && !st.down) {
        st.down = true;
        await notify({ level: 'warn', vendor: v.id, title: `${v.name}: refresh keeps failing`, message: `${st.failures} attempts in a row failed. Last error: ${st.lastError}. Your website is still served from the last good data.` });
      }
    }
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      for (const v of hub.list()) {
        if (v.status !== 'live' || !v.schedule?.everyMinutes || v.protocol === 'upload') continue;
        const st = (state.vendors[v.id] ??= {});
        st.nextDue ??= v.lastFetch?.at ? Date.parse(v.lastFetch.at) + v.schedule.everyMinutes * 60_000 : 0; // after a restart, do not refetch what is still fresh
        if (typeof st.lastCount !== 'number' && v.lastFetch?.count) st.lastCount = v.lastFetch.count;
        const every = Math.max(v.schedule.everyMinutes * 60_000, (v.rateLimitSeconds ?? 0) * 1000);
        if (st.lastRun && st.nextDue > st.lastRun + every) st.nextDue = st.lastRun + every; // the schedule was shortened since this was set
        if (now() < st.nextDue) continue;
        await refreshOne(v, st);
        save();
      }
      await hub.fx?.tick(notify); // automatic currency rates, when switched on
    } catch { /* never crash the hub */ } finally { running = false; }
  }

  let timer = null;
  return {
    tick, notify,
    start() { if (!timer) { timer = setInterval(() => { tick(); }, tickMs); timer.unref?.(); setTimeout(() => { tick(); }, 10_000).unref?.(); } },
    stop() { if (timer) clearInterval(timer); timer = null; },
    status() {
      return { settings: { ...state.settings }, channels: channelsOn(), alerts: state.alerts.slice(0, 30),
        vendors: Object.fromEntries(Object.entries(state.vendors).map(([id, s]) => [id, { lastRun: s.lastRun ? new Date(s.lastRun).toISOString() : null, lastOk: s.lastOk ? new Date(s.lastOk).toISOString() : null, nextDue: s.nextDue ? new Date(s.nextDue).toISOString() : null, failures: s.failures ?? 0, down: Boolean(s.down), lastError: s.lastError ?? '', ...health(s.history) }])) };
    },
    setSettings(b = {}) {
      const int = (v, lo, hi, label) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${label} must be a whole number from ${lo} to ${hi}`); return n; };
      state.settings = { ...state.settings, failures: int(b.failures ?? state.settings.failures, 1, 20, 'Failed attempts before an alert'), dropPct: int(b.dropPct ?? state.settings.dropPct, 5, 95, 'Stock drop percent') };
      save(); return { ...state.settings };
    },
    /** Alert channels are secrets: write-only, stored in the server's .env, never returned by the API. */
    setChannel(name, value) {
      const c = CHANNELS[name];
      if (!c) throw new Error('Unknown alert setting');
      const v = String(value ?? '').trim();
      if (v) c.check(v);
      if (/[\r\n\0]/.test(v)) throw new Error('Value may not contain line breaks');
      if (envFile) writeEnvVar(envFile, name, v);
      if (v) env[name] = v; else delete env[name];
      return channelsOn();
    },
  };
}
