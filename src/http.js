// fetch wrapper that follows redirects ONLY within the same host, so credentials in headers/bodies never leave the vendor.
export class RedirectError extends Error {
  constructor(message, status) { super(message); this.name = 'RedirectError'; this.status = status; this.redirect = true; }
}

export async function fetchSameHost(fetchImpl, url, init = {}, { maxHops = 3 } = {}) {
  let method = init.method ?? 'GET', body = init.body;
  for (let hop = 0; ; hop++) {
    const res = await fetchImpl(url, { ...init, method, body, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(res.status)) return res;
    const loc = res.headers.get('location');
    const cur = new URL(url), next = loc ? new URL(loc, cur) : null;
    if (!next) throw new RedirectError(`HTTP ${res.status} redirect without a location`, res.status);
    const same = next.origin === cur.origin || (next.hostname === cur.hostname && next.protocol === 'https:');
    if (!same) throw new RedirectError(`The vendor redirected to another host (${next.host}). Update the URL instead of following it, so credentials are not sent elsewhere.`, res.status);
    if (hop >= maxHops) throw new RedirectError('Too many redirects', res.status);
    if (res.status === 303) { method = 'GET'; body = undefined; }
    url = next.toString();
  }
}
