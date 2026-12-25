// The public API described once: served as OpenAPI JSON (for tools) and as a readable page (for the website team). Contains no vendor information.
const FIELDS = {
  id: 'Unique stone id: <source>-<stock number>', source: 'Neutral name of the supplier of this stone', stockId: 'Stock number', certificateNo: 'Certificate number', lab: 'Grading lab (GIA, IGI, HRD ...)',
  shape: 'Round, Princess, Cushion, Emerald, Oval, Pear, Marquise, Radiant, Heart, Asscher ...', carat: 'Carat weight', color: 'D-Z or a fancy colour name', clarity: 'FL, IF, VVS1 ... I3',
  cut: 'Ideal / Excellent / Very Good / Good / Fair / Poor', polish: 'Same scale as cut', symmetry: 'Same scale as cut', fluorescence: 'None / Faint / Medium / Strong / Very Strong (+ colour)',
  pricePerCarat: 'Your price per carat (markup included)', totalPrice: 'Your total price (markup included)', imageUrl: 'Picture link (on this API\'s own address when the picture proxy is on)', videoUrl: 'Video link', certificateUrl: 'Certificate link',
};
const stone = { type: 'object', additionalProperties: true, properties: Object.fromEntries(Object.entries(FIELDS).map(([k, d]) => [k, { description: d, type: ['carat', 'pricePerCarat', 'totalPrice'].includes(k) ? 'number' : 'string' }])) };
const list = (name, description, example) => ({ name, in: 'query', required: false, description, schema: { type: 'string' }, ...(example ? { example } : {}) });

export function openApi({ baseUrl = '' } = {}) {
  const security = [{ ApiKey: [] }];
  return {
    openapi: '3.0.3',
    info: { title: 'Diacrown Stock API', version: '1.0.0', description: 'Live diamond and gemstone stock from all suppliers in one clean list. Every request needs your API key in the x-api-key header.' },
    ...(baseUrl ? { servers: [{ url: baseUrl }] } : {}),
    components: { securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' } }, schemas: { Stone: stone } },
    security,
    paths: {
      '/api/stock': { get: { summary: 'All stock, one list', description: 'Every supplier your key can see, merged. Values use one vocabulary, a certificate offered by several suppliers is listed once (lowest price), and stones without a price are left out.',
        parameters: [
          list('shape', 'One or more shapes, comma separated. Common codes work too (RD = Round).', 'Round,Oval'), list('color', 'Letters or ranges, e.g. D-F,H', 'D-F'), list('clarity', 'Grades or ranges, e.g. IF-VS2', 'IF-VS2'),
          list('cut', 'Cut grade(s)', 'Excellent'), list('polish', 'Polish grade(s)'), list('symmetry', 'Symmetry grade(s)'), list('fluorescence', 'Fluorescence, e.g. None,Faint'), list('lab', 'Lab(s), e.g. GIA,IGI'),
          list('source', 'Only these supplier names (as shown in "sources")'), list('carat_min', 'Minimum carat'), list('carat_max', 'Maximum carat'), list('price_min', 'Minimum total price'), list('price_max', 'Maximum total price'),
          list('ppc_min', 'Minimum price per carat'), list('ppc_max', 'Maximum price per carat'), list('has_image', 'Set to 1 to return only stones with a picture'), list('has_video', 'Set to 1 for stones with a video'),
          list('has_certificate', 'Set to 1 for stones with a certificate number'), list('q', 'Find one stone by certificate number, stock number or id'),
          list('currency', 'Show prices in this currency, e.g. INR or EUR (default USD). Price filters (price_min, ppc_max ...) then mean that currency. The answer says which currency and rate were used.', 'INR'),
          { name: 'sort', in: 'query', description: 'Sort order (default price)', schema: { type: 'string', enum: ['price', '-price', 'carat', '-carat', 'ppc', '-ppc'] } },
          { name: 'limit', in: 'query', description: '1-1000 (default 100)', schema: { type: 'integer', minimum: 1, maximum: 1000 } }, { name: 'offset', in: 'query', description: 'Skip this many matches (paging)', schema: { type: 'integer', minimum: 0 } },
        ],
        responses: { 200: { description: 'A page of stones', content: { 'application/json': { schema: { type: 'object', properties: { updatedAt: { type: 'string', format: 'date-time' }, currency: { type: 'string', description: 'Currency of every price in this answer: USD unless you asked for another with ?currency=' }, rate: { type: 'number', description: 'Only when not USD: how many of that currency one US dollar buys (the rate used)' }, total: { type: 'integer', description: 'Stones in the feed' }, matches: { type: 'integer', description: 'Stones matching your filters' }, limit: { type: 'integer' }, offset: { type: 'integer' }, sources: { type: 'array', items: { type: 'object', properties: { source: { type: 'string' }, count: { type: 'integer' }, updatedAt: { type: 'string', format: 'date-time' } } } }, items: { type: 'array', items: { $ref: '#/components/schemas/Stone' } } } } } } }, 400: { description: 'A filter value could not be read (the message says which)' }, 401: { description: 'Missing or invalid API key' } } } },
      '/api/changes': { get: { summary: 'What changed: new, sold and repriced stones', description: 'Compared with the previous refresh of each supplier. History is kept for 30 days.',
        parameters: [list('since', 'Only changes after this date/time (default: last 7 days)', '2030-01-31'), list('currency', 'Show prices in this currency, e.g. INR or EUR (default USD)', 'INR'), { name: 'type', in: 'query', schema: { type: 'string', enum: ['added', 'removed', 'repriced'] }, description: 'Only one kind of change' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000 } }, { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } }],
        responses: { 200: { description: 'Changes, newest first, plus a per-day summary', content: { 'application/json': { schema: { type: 'object', properties: { since: { type: 'string' }, currency: { type: 'string', description: 'Currency of every price in this answer: USD unless you asked for another with ?currency=' }, rate: { type: 'number', description: 'Only when not USD: how many of that currency one US dollar buys (the rate used)' }, total: { type: 'integer' }, daily: { type: 'array', items: { type: 'object', properties: { date: { type: 'string' }, added: { type: 'integer' }, removed: { type: 'integer' }, repriced: { type: 'integer' } } } }, events: { type: 'array', items: { type: 'object', properties: { at: { type: 'string', format: 'date-time' }, type: { type: 'string', enum: ['added', 'removed', 'repriced'] }, source: { type: 'string' }, item: { $ref: '#/components/schemas/Stone' }, was: { type: 'object', description: 'For repriced stones: the earlier prices', properties: { pricePerCarat: { type: 'number' }, totalPrice: { type: 'number' } } } } } } } } } } }, 400: { description: 'A value could not be read' }, 401: { description: 'Missing or invalid API key' } } } },
    },
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** A plain, script-free documentation page (the console's strict security policy allows no inline scripts or styles). */
export function docsPage(spec) {
  const rows = (ps) => ps.map((p) => `<tr><td><code>${esc(p.name)}</code></td><td>${esc(p.description ?? '')}${p.example ? ` <em>e.g. <code>${esc(p.example)}</code></em>` : ''}</td></tr>`).join('');
  const sections = Object.entries(spec.paths).map(([route, { get: g }]) => `<section class="card"><h2><code>GET ${esc(route)}</code></h2><p>${esc(g.summary)}. ${esc(g.description ?? '')}</p><table class="tbl"><thead><tr><th>Parameter</th><th>Meaning</th></tr></thead><tbody>${rows(g.parameters)}</tbody></table>
<h3>Example</h3><pre><code>curl -H "x-api-key: YOUR_KEY" "${esc(spec.servers?.[0]?.url ?? 'https://your-address')}${esc(route)}${route === '/api/stock' ? '?shape=Round&amp;carat_min=1&amp;color=D-F&amp;sort=price&amp;limit=20' : '?since=2030-01-31'}"</code></pre></section>`).join('\n');
  const fields = Object.entries(FIELDS).map(([k, d]) => `<tr><td><code>${esc(k)}</code></td><td>${esc(d)}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(spec.info.title)}</title><link rel="stylesheet" href="/admin/style.css"></head>
<body><main class="docs"><h1>${esc(spec.info.title)}</h1><p>${esc(spec.info.description)}</p>
<p>Machine-readable version: <a href="/api/openapi.json">/api/openapi.json</a> (import it into Postman, Swagger or code generators).</p>
${sections}
<section class="card"><h2>Fields of a stone</h2><table class="tbl"><thead><tr><th>Field</th><th>Meaning</th></tr></thead><tbody>${fields}</tbody></table><p class="hint">A field is left out when a supplier did not provide it.</p></section>
<section class="card"><h2>Errors</h2><p><code>401</code> missing or wrong key &middot; <code>403</code> your key may not use that supplier &middot; <code>400</code> a filter value could not be read (the message names it) &middot; <code>429</code> too many requests, wait and retry &middot; <code>5xx</code> try again shortly.</p></section>
</main></body></html>`;
}
