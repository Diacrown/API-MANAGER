// Picture / video / certificate proxy: the public feed can hand out links on YOUR domain instead of the vendor's, so partners never see where a stone comes from.
//  * The link carries a signature over (stone id, kind) and nothing else. The address that is fetched comes from the vendor's own data, never from the request, so this is not an open proxy.
//  * Downloads go only to public internet addresses (private ranges, loopback and cloud-metadata addresses are refused, also after DNS and after redirects).
//  * Only picture, video and PDF files are served (never HTML or SVG), with headers that stop a browser from running them.
//  * Files are cached on disk (limited size, pruned oldest first), so a vendor is asked once, not for every visitor.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { isPrivateIp, checkedLookup } from './monitor.js';

export const MEDIA_MODES = ['off', 'images', 'all'];
const KINDS = { image: 'imageUrl', video: 'videoUrl', certificate: 'certificateUrl' };
const ALLOWED = { image: /^image\/(jpeg|png|gif|webp|avif|bmp|tiff)$/, video: /^(video\/(mp4|webm|quicktime|ogg|x-m4v)|application\/ogg)$/, certificate: /^(application\/pdf|image\/(jpeg|png|gif|webp|avif|bmp|tiff))$/ };
const FILE_EXT = { video: /\.(mp4|webm|mov|m4v|ogv)$/i, certificate: /\.(pdf|jpe?g|png|gif|webp)$/i };
const LIMITS = { image: 15_000_000, video: 80_000_000, certificate: 15_000_000 };

/** Downloads a URL to a file: public addresses only, http/https, at most 3 redirects, size and time limits. Resolves { type, size }. */
export function guardedDownload(startUrl, dest, { maxBytes, timeoutMs = 20_000, deadlineMs = 60_000, accept = () => true, lookup, userAgent = 'DiacrownStockHub' } = {}) {
  const check = (raw) => {
    let u; try { u = new URL(raw); } catch { throw new Error('not a valid URL'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('only http and https links are allowed');
    if (u.username || u.password) throw new Error('links with a login inside are not allowed');
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) throw new Error('not a public address');
    if (net.isIP(h) && isPrivateIp(h)) throw new Error('not a public address'); // a literal IP never goes through DNS, so it is checked here
    return u;
  };
  return new Promise((resolveRaw, rejectRaw) => {
    let current = null, finished = false;
    const finish = (fn, v) => { if (finished) return; finished = true; clearTimeout(timer); fn(v); };
    const resolve = (v) => finish(resolveRaw, v), reject = (e) => finish(rejectRaw, e);
    // An overall deadline: the idle timeout alone lets a source that drips one byte at a time hold a download slot for ever.
    const timer = setTimeout(() => { current?.destroy(new Error('took too long')); fsp.rm(dest, { force: true }).finally(() => reject(new Error('took too long'))); }, deadlineMs);
    const hop = (raw, n) => {
      let u; try { u = check(raw); } catch (e) { return reject(e); }
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request(u, { method: 'GET', headers: { 'User-Agent': userAgent, Accept: '*/*', 'Accept-Encoding': 'identity' }, lookup: checkedLookup(lookup), agent: false, timeout: timeoutMs }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          res.resume();
          if (n >= 3 || !res.headers.location) return reject(new Error('too many redirects'));
          let next; try { next = new URL(res.headers.location, u).href; } catch { return reject(new Error('bad redirect')); }
          return hop(next, n + 1);
        }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error(`the source answered HTTP ${res.statusCode}`)); }
        const type = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (!accept(type)) { res.resume(); return reject(new Error('the source did not return the right kind of file')); } // decided from the headers, before anything is written
        const len = Number(res.headers['content-length']);
        if (len > maxBytes) { res.resume(); return reject(new Error('the file is too large')); }
        const out = fs.createWriteStream(dest, { flags: 'w', mode: 0o600 });
        let size = 0, dead = false;
        const fail = (e) => { if (dead) return; dead = true; res.destroy(); out.destroy(); fsp.rm(dest, { force: true }).finally(() => reject(e)); };
        current = res;
        res.on('data', (c) => { size += c.length; if (size > maxBytes) fail(new Error('the file is too large')); });
        res.on('error', fail); out.on('error', fail);
        res.on('aborted', () => fail(new Error('the connection was cut')));
        out.on('finish', () => { if (!dead) resolve({ type, size }); });
        res.pipe(out);
      });
      current = req;
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', reject);
      req.end();
    };
    hop(startUrl, 0);
  });
}

export function createMedia({ feed, dir, signingKey, download = guardedDownload, now = () => Date.now(), maxCacheBytes = 1_500_000_000, ttlMs = 7 * 86_400_000, maxConcurrent = 6 }) {
  const enabled = Buffer.isBuffer(signingKey) && signingKey.length >= 16;
  const sigOf = (id, kind) => crypto.createHmac('sha256', signingKey).update(`media|${kind}|${id}`).digest('base64url').slice(0, 22);
  const sigOk = (id, kind, got) => { const a = Buffer.from(sigOf(id, kind)), b = Buffer.from(String(got ?? '')); return a.length === b.length && crypto.timingSafeEqual(a, b); };
  const inflight = new Map(), failed = new Map();
  let active = 0, lastPrune = 0;

  /** A copy of the item with its links on this hub where the setting asks for it. */
  function rewrite(item, mode, base = '') {
    if (mode === 'off' || !item) return item;
    const out = { ...item };
    for (const [kind, field] of Object.entries(KINDS)) {
      const url = item[field]; if (!url) continue;
      if (kind !== 'image' && mode !== 'all') continue;
      try {
        if (kind !== 'image' && !FILE_EXT[kind].test(new URL(url).pathname)) continue; // a web page (viewer) cannot be proxied: it would break
        if (!enabled) throw new Error('proxy unavailable');
        out[field] = `${base}/api/media/${encodeURIComponent(item.id)}/${kind}?s=${sigOf(item.id, kind)}`;
      } catch { delete out[field]; } // never fall back to the vendor's own address: leaving the link out is the safe failure (also for an id that cannot be put in a URL)
    }
    return out;
  }

  const keyFor = (id, kind, url) => crypto.createHash('sha256').update(`${kind}|${id}|${url}`).digest('hex').slice(0, 40);
  async function prune() {
    if (now() - lastPrune < 60_000) return; lastPrune = now();
    try {
      const files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.bin'));
      const stats = (await Promise.all(files.map(async (f) => { try { const s = await fsp.stat(path.join(dir, f)); return { f, size: s.size, t: s.mtimeMs }; } catch { return null; } }))).filter(Boolean);
      let total = stats.reduce((a, s) => a + s.size, 0);
      for (const s of stats.sort((a, b) => a.t - b.t)) {
        if (total <= maxCacheBytes * 0.9 && now() - s.t < ttlMs * 2) break;
        total -= s.size; await fsp.rm(path.join(dir, s.f), { force: true }); await fsp.rm(path.join(dir, s.f.replace(/\.bin$/, '.json')), { force: true });
      }
    } catch { /* nothing cached yet */ }
  }
  const readMeta = (k) => { try { return JSON.parse(fs.readFileSync(path.join(dir, `${k}.json`), 'utf8')); } catch { return null; } };

  async function fetchToCache(k, kind, url) {
    if (inflight.has(k)) return inflight.get(k);
    const job = (async () => {
      if (active >= maxConcurrent) { const e = new Error('busy'); e.busy = true; throw e; }
      active++;
      try {
        await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
        const tmp = path.join(dir, `${k}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
        let r;
        try { r = await download(url, tmp, { maxBytes: LIMITS[kind], accept: (type) => ALLOWED[kind].test(type) }); }
        catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
        if (!ALLOWED[kind].test(r.type)) { await fsp.rm(tmp, { force: true }); throw new Error(`the source did not return a ${kind} file`); }
        if (!r.size) { await fsp.rm(tmp, { force: true }); throw new Error('the file is empty'); }
        await fsp.rename(tmp, path.join(dir, `${k}.bin`));
        const meta = { type: r.type, size: r.size, at: now() };
        await fsp.writeFile(path.join(dir, `${k}.json`), JSON.stringify(meta), { mode: 0o600 });
        prune();
        return meta;
      } finally { active--; }
    })().finally(() => inflight.delete(k));
    inflight.set(k, job);
    return job;
  }

  /** Serves GET /api/media/:id/:kind?s=sig. `send` writes a JSON error. */
  async function serve(req, res, rawId, kind, sig, send) {
    let id; try { id = decodeURIComponent(rawId); } catch { return send(404, { error: 'not_found' }); }
    if (!enabled || !KINDS[kind] || !sigOk(id, kind, sig)) return send(404, { error: 'not_found' });
    const item = feed.findItem(id);
    const url = item?.[KINDS[kind]];
    if (!url) return send(404, { error: 'not_found' });
    const k = keyFor(id, kind, url);
    let meta = readMeta(k);
    const fresh = meta && now() - meta.at < ttlMs && fs.existsSync(path.join(dir, `${k}.bin`));
    if (!fresh) {
      const haveOld = Boolean(meta && fs.existsSync(path.join(dir, `${k}.bin`)));
      const recentlyFailed = failed.has(k) && now() - failed.get(k) < 5 * 60_000;
      if (recentlyFailed && !haveOld) return send(502, { error: 'unavailable', message: 'This file is not available right now' });
      if (!recentlyFailed) { // (after a recent failure an old copy is served as is, without asking the source again)
        try { meta = await fetchToCache(k, kind, url); failed.delete(k); }
        catch (e) {
          if (e.busy) { if (!haveOld) return send(503, { error: 'busy', message: 'Try again in a moment' }, { 'Retry-After': '5' }); }
          else { failed.set(k, now()); if (failed.size > 5000) failed.clear(); if (!haveOld) return send(502, { error: 'unavailable', message: 'This file is not available right now' }); }
          // a refresh failed but an older copy exists: serve that
        }
      }
    }
    const file = path.join(dir, `${k}.bin`);
    let st; try { st = await fsp.stat(file); } catch { return send(502, { error: 'unavailable', message: 'This file is not available right now' }); }
    if (!st.size) { await fsp.rm(file, { force: true }); return send(502, { error: 'unavailable', message: 'This file is not available right now' }); }
    const headers = {
      'Content-Type': meta.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400', ETag: `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`,
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'cross-origin', 'Content-Disposition': 'inline', 'Referrer-Policy': 'no-referrer',
    };
    if (req.headers['if-none-match'] === headers.ETag) { res.writeHead(304, headers); return res.end(); }
    let start = 0, end = st.size - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && (range[1] || range[2])) {
      if (range[1] === '') { start = Math.max(0, st.size - Number(range[2])); } else { start = Number(range[1]); if (range[2] !== '') end = Math.min(end, Number(range[2])); }
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      status = 206; headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(file, { start, end });
    rs.on('error', () => res.destroy());
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  }

  async function stats() {
    try { const files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.bin')); let bytes = 0; for (const f of files) { try { bytes += (await fsp.stat(path.join(dir, f))).size; } catch {} } return { files: files.length, bytes }; } catch { return { files: 0, bytes: 0 }; }
  }
  async function clear() { try { await fsp.rm(dir, { recursive: true, force: true }); } catch {} failed.clear(); }
  return { enabled, rewrite, serve, stats, clear, sigOf };
}
