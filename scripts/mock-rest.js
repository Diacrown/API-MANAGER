// A stand-in REST vendor for tests and `npm run demo`. All credentials here are fake. NOT a real vendor.
import http from 'node:http';

export const FAKE = { token: 'demo-token', apiKey: 'demo-key', user: 'demo-user', pass: 'demo-pass', sessionToken: 'session-abc', oddPass: 'p@ss w/ord#1&x' };
const SHAPES = ['Round', 'Oval', 'Pear', 'Cushion'];

export const makeRows = (n) => Array.from({ length: n }, (_, i) => ({
  stock_no: `RG${1000 + i}`, shape: SHAPES[i % 4], weight: +(0.5 + (i % 30) / 10).toFixed(2), colour: 'DEFGH'[i % 5], purity: ['VS1', 'VS2', 'SI1'][i % 3],
  price: 1500 + (i % 50) * 40, city: ['Mumbai', 'Surat'][i % 2],
}));

export function startRestMock({ port = 0, rows = 120, pageSize = 50, minIntervalMs = 0 } = {}) {
  const all = makeRows(rows);
  const stats = { calls: 0, last: null, paths: [], logins: 0, bodies: [] };
  let lastInventoryCall = 0;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    stats.calls++; stats.paths.push(req.url); stats.last = { headers: req.headers, url: req.url };
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const basic = Buffer.from(`${FAKE.user}:${FAKE.pass}`).toString('base64');
    const authed = req.headers.authorization === `Bearer ${FAKE.token}` || req.headers['x-api-key'] === FAKE.apiKey
      || u.searchParams.get('apikey') === FAKE.apiKey || req.headers.authorization === `Basic ${basic}`;
    const slice = (start, size) => all.slice(start, start + size);
    const path = u.pathname;

    if (path === '/v1/html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!DOCTYPE html><html><body>Please log in</body></html>'); }
    if (path === '/v1/redirect-away') { res.writeHead(302, { Location: 'http://evil.invalid/steal' }); return res.end(); }
    if (path === '/v1/redirect-same') { res.writeHead(301, { Location: '/v1/page' }); return res.end(); }
    if (path === '/v1/login' && req.method === 'POST') {
      let b = ''; req.on('data', (c) => (b += c)); return req.on('end', () => {
        let j = {}; try { j = JSON.parse(b); } catch { j = Object.fromEntries(new URLSearchParams(b)); }
        if (j.user !== FAKE.user || j.password !== FAKE.pass || !String(req.headers['content-type']).includes('json')) return json(401, { error: 'bad login' });
        json(200, { result: { stones: all.slice(0, 10) } });
      });
    }
    // --- "log in, get a token, then fetch" vendor (shape modelled on a documented client API; all values fake)
    if (path === '/auth/login' && req.method === 'POST') {
      let b = ''; req.on('data', (c) => (b += c)); return req.on('end', () => {
        stats.logins++; let j = {}; try { j = JSON.parse(b); } catch {}
        const d = j.data ?? {};
        if (d.userName !== FAKE.user || d.password !== FAKE.pass) return json(200, { success: false, statusCode: 401, message: 'Invalid credentials' });
        json(200, { success: true, statusCode: 200, data: { token: FAKE.sessionToken, userDetails: { name: 'demo' } }, message: 'Congratulations! You have successfully logged in.' });
      });
    }
    if (path === '/auth/login-nodata' && req.method === 'POST') return json(200, { success: true, data: {} });
    if (path === '/auth/stocks' && req.method === 'POST') {
      let b = ''; req.on('data', (c) => (b += c)); return req.on('end', () => {
        let j = {}; try { j = JSON.parse(b); } catch {}
        stats.bodies.push(j);
        if (req.headers.authorization !== `Bearer ${FAKE.sessionToken}`) return json(404, { success: false, statusCode: 404, message: 'You are not allowed to perform this action!' });
        const d = j.data ?? {};
        if (d.page) return json(200, { success: true, statusCode: 200, data: { stocks: slice((d.page - 1) * d.limit, d.limit), total: all.length } });
        json(200, { success: true, statusCode: 200, data: { stocks: all, total: all.length } });
      });
    }
    // --- plain XML file in RapNet layout, no login (all values fake)
    if (path === '/ms/feed.xml') {
      const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
      const stones = all.slice(0, 25).map((r, i) => `<Diamond><StockNo>MS-${i}</StockNo><Shape>ROUND</Shape><Weight>${r.weight}</Weight><Color>G</Color><Clarity>VS1</Clarity><CutGrade>EX</CutGrade><Polish>EX</Polish><Symmetry>VG</Symmetry><FluorescenceIntensity>NONE</FluorescenceIntensity><Lab>GIA</Lab><CertificateNo>${2000000000 + i}</CertificateNo><Rapprice>6000</Rapprice><RapNetPrice>3900</RapNetPrice><RapNetDiscount>-35</RapNetDiscount><ImageURL>${esc('https://example.invalid/i.jpg?a=1&b=2')}</ImageURL><VideoURL>https://example.invalid/v.html</VideoURL></Diamond>`).join('');
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(`<?xml version="1.0" encoding="utf-8"?><DiamondFeed><Diamonds>${stones}</Diamonds></DiamondFeed>`);
    }
    // --- OAuth-style password grant (form body) -> JSON access_token -> Bearer StockList?dt= (all values fake)
    if (path === '/sd/token' && req.method === 'POST') {
      let b = ''; req.on('data', (c) => (b += c)); return req.on('end', () => {
        stats.logins++; const f = Object.fromEntries(new URLSearchParams(b));
        stats.bodies.push({ form: f, contentType: req.headers['content-type'] });
        if (f.username !== FAKE.user || f.password !== FAKE.pass || f.grant_type !== 'password') return json(400, { error: 'invalid_grant', error_description: 'The user name or password is incorrect.' });
        json(200, { access_token: FAKE.sessionToken, token_type: 'bearer', expires_in: 259199 });
      });
    }
    if (path === '/sd/StockList') {
      stats.bodies.push({ dt: u.searchParams.get('dt'), auth: req.headers.authorization });
      if (req.headers.authorization !== `Bearer ${FAKE.sessionToken}`) return json(401, { Message: 'Authorization has been denied for this request.' });
      if (!u.searchParams.get('dt')) return json(400, { Message: 'dt is required' });
      return json(200, all.slice(0, 40).map((r, i) => ({ RowNo: i + 1, WEB_DATE: '2021-09-18T12:48:33.66', StnStatus: 'Available', PacketNo: `SD-${i}`, Cts: r.weight, S_CODE: 'R', Shape: 'ROUND', C_CODE: 2, Color: 'E', Q_CODE: 3, Purity: 'VVS1', CT_CODE: 1, Cut: 'EX' })));
    }
    // --- vendor that swaps an API key (request header) for a token (XML reply), then lists stones as a JSON array (all values fake)
    if (path === '/pb/token') {
      stats.logins++;
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(req.headers.apikey === FAKE.apiKey
        ? `<Response><Message/><Status>200</Status><Token>${FAKE.sessionToken}</Token></Response>`
        : '<Response><Message>Invalid API key</Message><Status>401</Status><Token/></Response>');
    }
    if (path === '/pb/stones') {
      stats.bodies.push({ tokenHeader: req.headers.token });
      if (req.headers.token !== FAKE.sessionToken) return json(401, { Message: 'Authorization has been denied' });
      return json(200, all.slice(0, 30).map((r, i) => ({ 'Stock #': `PB-${i}`, Availability: 'G', Shape: 'ROUND', Weight: r.weight, Color: 'M', Clarity: 'VVS1', 'Cut Grade': 'VG', 'Fluorescence Intensity': 'NON', Rapprice: 3500, RapNetPrice: 2012.5, 'Rapnet Discount %': 42.5, 'Depth %': 64.9, 'Table %': 58, 'Crown Height': 16.5, 'Laser Inscription': 'GIA 1', 'Member Comments': 'NO BGM', Country: 'INDIA', City: 'MUMBAI', 'Diamond Image': 'https://example.invalid/i.jpg', 'Diamond Video': 'https://example.invalid/v.html', Length: 6.02, Width: 5.92, Height: 3.88 })));
    }
    // --- vendor with the login inside the URL path and a "one request per interval" rule
    const inv = path.match(/^\/cp\/(GetInventory|DownloadInventoryFile)\/([^/]+)\/([^/]+)$/);
    if (inv) {
      if (minIntervalMs && Date.now() - lastInventoryCall < minIntervalMs) { lastInventoryCall = Date.now(); return json(429, { message: 'Only one request every five minutes is allowed' }); }
      lastInventoryCall = Date.now();
      const [u1, p1] = [decodeURIComponent(inv[2]), decodeURIComponent(inv[3])];
      if (u1 !== FAKE.user || (p1 !== FAKE.pass && p1 !== FAKE.oddPass)) return json(401, { message: 'Invalid user' });
      if (inv[1] === 'DownloadInventoryFile') { res.writeHead(200, { 'Content-Type': 'text/csv' }); return res.end(['Loat_NO,Weight,Shape', ...all.slice(0, 20).map((r) => `${r.stock_no},${r.weight},${r.shape}`)].join('\n')); }
      return json(200, all.slice(0, 25).map((r) => ({ Loat_NO: r.stock_no, Status: 'Available', Shape: r.shape.toUpperCase(), Weight: r.weight, Color: r.colour, Clarity: r.purity, Depth: 3.1, TotalDepth: 60.8, Table: 59, Rap: 1100, Discount: -41, Dcaret: 649, NetDollar: +(649 * r.weight).toFixed(2), Location: 'HK' })));
    }
    if (!authed) return json(401, { error: 'unauthorized' });

    if (path === '/v1/page') { // ?page=1&size=50 -> { data: [...] }
      const size = Number(u.searchParams.get('size') ?? pageSize), page = Number(u.searchParams.get('page') ?? 1);
      return json(200, { status: 'ok', data: slice((page - 1) * size, size) });
    }
    if (path === '/v1/ignores-page') return json(200, { data: slice(0, pageSize) }); // vendor that ignores ?page=
    if (path === '/v1/offset') {
      const limit = Number(u.searchParams.get('limit') ?? pageSize), offset = Number(u.searchParams.get('offset') ?? 0);
      return json(200, { total: all.length, rows: slice(offset, limit) });
    }
    if (path === '/v1/next') { // relative next link
      const from = Number(u.searchParams.get('from') ?? 0), rows = slice(from, pageSize);
      return json(200, { items: rows, meta: { next: from + pageSize < all.length ? `/v1/next?from=${from + pageSize}` : null } });
    }
    if (path === '/v1/next-evil') return json(200, { items: slice(0, 5), meta: { next: 'http://evil.invalid/steal' } });
    if (path === '/v1/cursor') {
      const c = Number(u.searchParams.get('cursor') ?? 0), rows = slice(c, pageSize);
      return json(200, { items: rows, nextCursor: c + pageSize < all.length ? String(c + pageSize) : null });
    }
    if (path === '/v1/csv') {
      res.writeHead(200, { 'Content-Type': 'text/csv' });
      return res.end(['stock_no,shape,weight', ...all.slice(0, 30).map((r) => `${r.stock_no},${r.shape},${r.weight}`)].join('\n'));
    }
    if (path === '/v1/xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(`<Stones>${all.slice(0, 12).map((r) => `<Stone><stock_no>${r.stock_no}</stock_no><shape>${r.shape}</shape></Stone>`).join('')}</Stones>`);
    }
    if (path === '/v1/array') return json(200, all.slice(0, 7));
    if (path === '/v1/slow-fail') return json(500, { error: 'boom' });
    return json(404, { error: 'not found' });
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r({ srv, base: `http://127.0.0.1:${srv.address().port}`, stats, all })));
}
