// Diacrown Stock Hub – admin console (no build step, no inline styles/scripts: CSP-friendly).
const app = document.getElementById('app');

// ---------- helpers ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}
const cellText = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const mount = (el, ...kids) => { el.replaceChildren(...kids.flat().filter(Boolean)); return el; };

async function api(method, path, body) {
  const res = await fetch(`/admin/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'diacrown' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('Signed out'); }
  if (!res.ok) { const e = new Error(data.message || `Request failed (${res.status})`); e.code = data.error; throw e; }
  return data;
}

const toasts = h('div', { class: 'toasts' });
document.body.append(toasts);
function toast(msg, bad = false) { const t = h('div', { class: `toast${bad ? ' bad' : ''}` }, msg); toasts.append(t); setTimeout(() => t.remove(), bad ? 7000 : 3500); }
const fail = (e) => toast(e.message, true);

async function busy(btn, fn) {
  const old = [...btn.childNodes]; btn.disabled = true; btn.replaceChildren(h('span', { class: 'spin' }), ' Working…');
  try { return await fn(); } catch (e) { fail(e); } finally { btn.disabled = false; btn.replaceChildren(...old); }
}
function modal(title, body, actions, { dismissible = true } = {}) {
  const close = () => ov.remove();
  const ov = h('div', { class: 'overlay', onclick: (e) => dismissible && e.target === ov && close() },
    h('div', { class: 'modal' }, h('h2', {}, title), body, h('div', { class: 'acts' }, actions(close))));
  document.body.append(ov); return close;
}
const confirmBox = (title, text, okLabel, danger = true) => new Promise((resolve) => {
  modal(title, h('p', {}, text), (close) => [
    h('button', { class: 'btn', onclick: () => { close(); resolve(false); } }, 'Cancel'),
    h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => { close(); resolve(true); } }, okLabel)]);
});
const copy = async (text) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy failed - select and copy manually', true); } };
const ago = (iso) => { if (!iso) return 'never'; const s = (Date.now() - Date.parse(iso)) / 1000; if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return `${Math.floor(s / 86400)} d ago`; };
const badge = (status) => h('span', { class: `badge ${status}` }, status);
const field = (label, input, help) => h('label', { class: 'f' }, h('span', {}, label), input, help && h('small', {}, help));
const inp = (value, props = {}) => h('input', { value: value ?? '', ...props });

// tiny, safe markdown (HTML-escaped; only headings, tables, lists, code, bold, inline code, links)
function markdown(src) {
  const inline = (t) => {
    const out = []; const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\((?:https?:\/\/|\/)[^)\s]+\))/g; let last = 0, m;
    while ((m = re.exec(t))) {
      if (m.index > last) out.push(t.slice(last, m.index));
      if (m[1]) out.push(h('code', {}, m[1].slice(1, -1)));
      else if (m[2]) out.push(h('strong', {}, m[2].slice(2, -2)));
      else { const [, txt, url] = m[3].match(/\[([^\]]+)\]\(([^)]+)\)/); out.push(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, txt)); }
      last = re.lastIndex;
    }
    if (last < t.length) out.push(t.slice(last)); return out;
  };
  const root = h('div', { class: 'docs' }); const lines = src.split('\n'); let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++].replace(/^ {1,6}/, '')); i++; root.append(h('pre', {}, buf.join('\n'))); continue; }
    const hm = l.match(/^(#{1,3})\s+(.*)/); if (hm) { root.append(h(`h${hm[1].length}`, {}, inline(hm[2]))); i++; continue; }
    if (/^\|/.test(l) && /^\|[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '')) {
      const cells = (r) => r.replace(/^\||\|\s*$/g, '').split('|').map((c) => c.trim());
      const head = cells(l); i += 2; const body = [];
      while (i < lines.length && /^\|/.test(lines[i])) body.push(cells(lines[i++]));
      root.append(h('table', {}, head.some(Boolean) && h('thead', {}, h('tr', {}, head.map((c) => h('th', {}, inline(c))))), h('tbody', {}, body.map((r) => h('tr', {}, r.map((c) => h('td', {}, inline(c))))))));
      continue;
    }
    if (/^\s*[-*]\s+/.test(l)) { const ul = h('ul'); while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) ul.append(h('li', {}, inline(lines[i++].replace(/^\s*[-*]\s+/, '')))); root.append(ul); continue; }
    if (/^\s*\d+[.)]\s+/.test(l)) { const ol = h('ol'); while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) ol.append(h('li', {}, inline(lines[i++].replace(/^\s*\d+[.)]\s+/, '')))); root.append(ol); continue; }
    if (!l.trim()) { i++; continue; }
    const buf = [l]; i++; while (i < lines.length && lines[i].trim() && !/^(#|\s*```|\||\s*[-*]\s|\s*\d+[.)]\s)/.test(lines[i])) buf.push(lines[i++]);
    root.append(h('p', {}, inline(buf.join(' '))));
  }
  return root;
}

// ---------- state & routing ----------
const state = { vendors: [], problems: [], me: null, keysCount: 0 };
const route = () => { const [, a, b, c] = location.hash.split('/'); return { page: a || 'home', id: b, tab: c || 'overview' }; };
const go = (hash) => { location.hash = hash; };
window.addEventListener('hashchange', () => state.me && render());

// ---------- first-run setup ----------
function showSetup() {
  state.me = null;
  const pw = inp('', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 12 characters' });
  const pw2 = inp('', { type: 'password', autocomplete: 'new-password', placeholder: 'Repeat the password' });
  const err = h('p', { class: 'hint' }, '');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    if (pw.value !== pw2.value) { err.textContent = 'The two passwords do not match'; return; }
    try { await api('POST', '/setup', { password: pw.value }); toast('Password saved'); boot(); } catch (x) { err.textContent = x.message; }
  } }, h('h1', {}, 'Welcome'), h('p', { class: 'hint' }, 'Choose the admin password for the Diacrown Stock Hub. You will use it to sign in from now on.'), field('New password', pw), field('Repeat password', pw2), h('button', { class: 'btn primary', type: 'submit' }, 'Save and continue'), err);
  mount(app, h('div', { class: 'login' }, form)); pw.focus();
}

// ---------- login ----------
function showLogin(msg) {
  state.me = null;
  const user = inp('', { placeholder: 'Leave empty if you are the owner', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
  const pw = inp('', { type: 'password', placeholder: 'Password', autocomplete: 'current-password' });
  const code = inp('', { placeholder: '123456 or a recovery code', autocomplete: 'one-time-code', inputmode: 'text' });
  const codeField = field('Authenticator code', code, 'The 6-digit code from your authenticator app. Lost your phone? Use one of your recovery codes.');
  codeField.classList.add('hidden');
  const err = h('p', { class: 'hint' }, msg || '');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try { await api('POST', '/login', { password: pw.value, ...(user.value.trim() ? { username: user.value.trim() } : {}), ...(code.value ? { code: code.value } : {}) }); boot(); }
    catch (x) {
      if (x.code === 'code_required' || x.code === 'wrong_code') { codeField.classList.remove('hidden'); code.focus(); }
      err.textContent = x.code === 'code_required' ? 'Password accepted. Now enter the code from your authenticator app.' : x.message;
    }
  } }, h('h1', {}, 'Diacrown Stock Hub'), h('p', { class: 'hint' }, 'Sign in to manage vendor stock APIs.'), field('Username', user, 'Team members: your username. The owner leaves this empty.'), field('Password', pw), codeField, h('button', { class: 'btn primary', type: 'submit' }, 'Sign in'), err);
  mount(app, h('div', { class: 'login' }, form)); user.focus();
}

// ---------- shell ----------
async function boot() {
  try { const st = await fetch('/admin/api/status').then((r) => r.json()); if (st.setupRequired) return showSetup(); } catch { /* fall through to login */ }
  try { state.me = await api('GET', '/me'); } catch { return showLogin(); }
  if (!location.hash) location.hash = '#/home';
  render();
}
async function refreshVendors() { const r = await api('GET', '/vendors'); state.vendors = r.vendors; state.problems = r.problems ?? []; }

async function render() {
  try { await refreshVendors(); } catch (e) { if (!state.me) return; fail(e); state.vendors = []; state.problems = []; }
  const r = route();
  const can = state.me.can ?? {};
  document.body.classList.toggle('readonly', !can.write);
  const main = h('main', { class: 'main' }, h('div', { class: 'wrap', id: 'view' }));
  const side = h('aside', { class: 'side' },
    h('div', { class: 'brand' }, h('i'), 'Diacrown Stock Hub'),
    h('div', { class: 'who' }, h('b', {}, state.me.user?.name ?? 'Owner'), h('span', { class: `badge role-${state.me.user?.role ?? 'owner'}` }, state.me.user?.role ?? 'owner')),
    h('h4', {}, 'Vendors'),
    h('div', { class: 'list' },
      state.vendors.map((v) => h('button', { class: `nav${r.id === v.id ? ' active' : ''}`, onclick: () => go(`#/vendor/${v.id}`) },
        h('span', { class: `dot ${v.credentials.some((c) => c.primary && !c.set) ? 'bad' : v.status}` }), h('span', { class: 'grow' }, v.name))),
      !state.vendors.length && h('p', { class: 'hint nav' }, 'No vendors yet'),
      can.write && h('button', { class: 'nav', onclick: () => go('#/new') }, h('span', {}, '＋'), h('span', { class: 'grow' }, 'Add vendor'))),
    h('div', { class: 'foot' },
      h('button', { class: `nav${r.page === 'home' ? ' active' : ''}`, onclick: () => go('#/home') }, 'Dashboard'),
      h('button', { class: `nav${r.page === 'feed' ? ' active' : ''}`, onclick: () => go('#/feed') }, 'Combined feed'),
      h('button', { class: `nav${r.page === 'pricing' ? ' active' : ''}`, onclick: () => go('#/pricing') }, 'Pricing & markup'),
      can.keys && h('button', { class: `nav${r.page === 'keys' ? ' active' : ''}`, onclick: () => go('#/keys') }, 'API keys'),
      h('button', { class: `nav${r.page === 'monitor' ? ' active' : ''}`, onclick: () => go('#/monitor') }, 'Auto-refresh & alerts'),
      h('button', { class: `nav${r.page === 'activity' ? ' active' : ''}`, onclick: () => go('#/activity') }, 'Activity log'),
      can.users && h('button', { class: `nav${r.page === 'team' ? ' active' : ''}`, onclick: () => go('#/team') }, 'Team & roles'),
      h('button', { class: `nav${r.page === 'security' ? ' active' : ''}`, onclick: () => go('#/security') }, 'Security'),
      h('button', { class: 'nav', onclick: async () => { await api('POST', '/logout'); showLogin(); } }, 'Sign out')));
  mount(app, h('div', { class: 'shell' }, side, main));
  const view = main.querySelector('#view');
  try {
    if (r.page === 'vendor') await vendorPage(view, r.id, r.tab);
    else if (r.page === 'new') newVendorPage(view);
    else if (r.page === 'keys') await keysPage(view);
    else if (r.page === 'team') await teamPage(view);
    else if (r.page === 'pricing') await pricingPage(view);
    else if (r.page === 'feed') await feedPage(view);
    else if (r.page === 'monitor') await monitorPage(view);
    else if (r.page === 'security') await securityPage(view);
    else if (r.page === 'activity') await activityPage(view);
    else await homePage(view);
    if (!can.write) view.prepend(h('div', { class: 'banner info' }, can.upload ? 'Your role can look at everything and upload vendors\' stock files. Other changes are not allowed.' : 'Your role is read-only: you can look around, but changes are not allowed.'));
  } catch (e) { mount(view, h('div', { class: 'banner bad' }, e.message)); }
}

// ---------- setup checklists ----------
const DEFAULT_SETUP = [
  { text: 'Open the Credentials tab and enter this vendor\'s login or key.', check: 'credentials' },
  { text: 'On the Overview tab, click Run auto-setup. It tests the connection, reads the stock and marks the vendor live.', check: 'live' },
  { text: 'Open the Field mapping tab, check the fields and choose the price column. Save the mapping.' },
  { text: 'Set a markup on the Pricing page when the mapping is final.' }];
const manualKey = (id) => `dc_setup_${id}`;
const manualDone = (id) => { try { return new Set(JSON.parse(localStorage.getItem(manualKey(id)) || '[]')); } catch { return new Set(); } };
const saveManual = (id, set) => { try { localStorage.setItem(manualKey(id), JSON.stringify([...set])); } catch { /* private mode: ticks just are not remembered */ } };
/** The vendor's setup steps with "done" worked out: credentials and live are checked automatically, the rest are ticked by hand (remembered in this browser). */
function setupState(v) {
  const man = manualDone(v.id);
  return (v.setup?.length ? v.setup : DEFAULT_SETUP).map((st, i) => ({ ...st, i, done: st.check === 'credentials' ? v.credentials.filter((c) => c.primary).every((c) => c.set) : st.check === 'live' ? v.status === 'live' : man.has(i) }));
}
function setupList(v, repaint) {
  return h('ol', { class: 'steps setup' }, setupState(v).map((st) => h('li', { class: st.done ? 'done' : '' },
    st.check ? h('span', { class: `ic ${st.done ? 'ok' : 'todo'}` }, st.done ? '✓' : st.i + 1)
      : h('input', { type: 'checkbox', class: 'tick', checked: st.done, 'aria-label': `Mark step ${st.i + 1} done`, onchange: (e) => { const m = manualDone(v.id); if (e.target.checked) m.add(st.i); else m.delete(st.i); saveManual(v.id, m); repaint(); } }),
    h('div', {}, h('span', {}, st.text), st.check && h('span', { class: 'hint' }, st.done ? ' (done automatically)' : ' (ticks itself when done)')))));
}
function setupSummary(v) { const s = setupState(v); const done = s.filter((x) => x.done).length; const next = s.find((x) => !x.done); return { done, total: s.length, next }; }
function setupCard(v) {
  const box = h('div');
  const repaint = () => {
    const { done, total, next } = setupSummary(v);
    mount(box, h('details', { class: 'card setupcard', ...(done < total ? { open: '' } : {}) },
      h('summary', {}, h('h2', {}, 'Setup steps'), h('span', { class: `badge ${done === total ? 'ok' : 'warn'}` }, `${done} of ${total} done`), next && h('span', { class: 'hint' }, ` Next: ${next.text.slice(0, 90)}${next.text.length > 90 ? '…' : ''}`)),
      setupList(v, repaint)));
  };
  repaint();
  return { el: box, repaint };
}

// ---------- dashboard ----------
/** The API-key list, or null for roles that may not see it (the pages then simply leave out the key counts and nudges). */
const loadKeys = async () => (state.me.can?.keys ? api('GET', '/keys') : null);
async function homePage(view) {
  const keys = await loadKeys();
  const live = state.vendors.filter((v) => v.status === 'live').length;
  mount(view,
    h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'Dashboard'), h('div', { class: 'sub' }, 'Every vendor stock feed, in one place.'))),
    h('div', { class: 'grid g3' },
      stat('Vendors', state.vendors.length, `${live} live`),
      keys && stat('API keys', keys.keys.length + (keys.legacyEnvKey ? 1 : 0), 'for your website & partners'),
      stat('Items cached', state.vendors.reduce((n, v) => n + (v.lastFetch?.count ?? 0), 0).toLocaleString(), 'across all vendors')),
    state.problems?.length > 0 && h('div', { class: 'banner bad' }, h('strong', {}, 'Some vendor files are broken and were skipped: '), state.problems.map((x) => h('div', { class: 'mono' }, x.error))),
    keys && !keys.keys.length && !keys.legacyEnvKey && h('div', { class: 'banner warn' }, 'No API keys yet — the public feed links return 401 until you ', h('a', { href: '#/keys' }, 'create a key'), '.'),
    state.vendors.length > 0 && h('div', { class: 'card' }, h('h2', {}, 'Setup checklist — what to do for each vendor'),
      h('p', { class: 'hint' }, 'Follow the steps in order. “Credentials” and “live” tick themselves; tick the others by hand once you have done them.'),
      state.vendors.map((v) => {
        const holder = h('div');
        const repaint = () => { const q = setupSummary(v); mount(holder, h('details', { class: 'vsetup', ...(q.done < q.total ? { open: '' } : {}) },
          h('summary', {}, h('strong', {}, v.name), ' ', h('span', { class: `badge ${q.done === q.total ? 'ok' : 'warn'}` }, `${q.done} of ${q.total}`), q.next && h('span', { class: 'hint' }, ` Next: ${q.next.text.slice(0, 80)}${q.next.text.length > 80 ? '…' : ''}`)),
          setupList(v, repaint), h('a', { class: 'btn small', href: `#/vendor/${v.id}` }, `Open ${v.name}`))); };
        repaint(); return holder; })),
    h('div', { class: 'card' }, h('h2', {}, 'Vendors'),
      state.vendors.length ? h('div', { class: 'scroll' }, h('table', { class: 'tbl' },
        h('thead', {}, h('tr', {}, ['Vendor', 'Type', 'Status', 'Transport', 'Credentials', 'Markup', 'Last fetch', 'Items'].map((t) => h('th', {}, t)))),
        h('tbody', {}, state.vendors.map((v) => h('tr', {},
          h('td', {}, h('a', { href: `#/vendor/${v.id}` }, v.name)), h('td', {}, v.protocol === 'rest' ? 'REST' : v.protocol === 'upload' ? 'File upload' : 'SOAP'), h('td', {}, badge(v.status)),
          h('td', {}, v.protocol === 'upload' ? '—' : v.https ? h('span', { class: 'badge ok' }, 'https') : h('span', { class: 'badge warn' }, 'http')),
          h('td', {}, v.protocol === 'upload' ? '—' : v.credentials.filter((c) => c.primary).every((c) => c.set) ? h('span', { class: 'badge ok' }, 'set') : h('span', { class: 'badge bad' }, 'missing')),
          h('td', {}, h('a', { href: '#/pricing' }, markupText(v.markup)), v.markup.type !== 'none' && h('span', { class: 'hint' }, v.markup.source === 'vendor' ? ' (own)' : ' (global)')),
          h('td', {}, ago(v.lastFetch?.at)), h('td', {}, v.lastFetch?.count?.toLocaleString() ?? '—')))))) : h('p', { class: 'hint' }, 'Add your first vendor to get started.'),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => go('#/new') }, 'Add vendor'))));
}
const stat = (k, v, s) => h('div', { class: 'stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), h('div', { class: 's' }, s));

// ---------- new vendor ----------
function newVendorPage(view) {
  const protocol = h('select', {}, [['soap-1.1', 'SOAP web service (.NET .asmx)'], ['rest', 'REST / HTTP (JSON, XML or CSV)'], ['upload', 'No API — I upload the vendor\'s Excel / CSV stock file']].map(([v, l]) => h('option', { value: v }, l)));
  const f = { id: inp('', { placeholder: 'e.g. akarsh-exports' }), name: inp(''), endpoint: inp('', { placeholder: 'https://vendor.com/Service.asmx' }), wsdl: inp('', { placeholder: 'https://vendor.com/Service.asmx?WSDL' }), op: inp('GetStock'), ping: inp('HelloWorld'),
    auth: h('select', {}, [['none', 'None'], ['bearer', 'Bearer token'], ['basic', 'Username + password (Basic)'], ['header', 'API key in a header'], ['query', 'API key in the URL']].map(([v, l]) => h('option', { value: v }, l))),
    authName: inp('', { placeholder: 'e.g. X-API-Key' }), method: h('select', {}, ['GET', 'POST'].map((m) => h('option', { value: m }, m))) };
  f.name.addEventListener('input', () => { if (!f.id.dataset.touched) f.id.value = f.name.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); });
  f.id.addEventListener('input', () => { f.id.dataset.touched = '1'; });
  f.endpoint.addEventListener('blur', () => { if (protocol.value === 'soap-1.1' && !f.wsdl.value && /\.asmx$/i.test(f.endpoint.value)) f.wsdl.value = `${f.endpoint.value}?WSDL`; });
  const soapBox = h('div', { class: 'fgrid' }, field('WSDL URL', f.wsdl, 'Usually the service URL + ?WSDL'), field('Stock method name', f.op, 'e.g. GetWebStock'), field('Test method (optional)', f.ping, 'A no-login method such as HelloWorld, used to prove the service is reachable'));
  const nameField = field('Header / parameter name', f.authName, 'The name the vendor expects, e.g. X-API-Key or apikey');
  const restBox = h('div', { class: 'fgrid' }, field('Request method', f.method), field('Authentication', f.auth), nameField);
  const endpointField = field('Endpoint URL', f.endpoint);
  const sync = () => { const r = protocol.value === 'rest', u = protocol.value === 'upload'; soapBox.classList.toggle('hidden', r || u); restBox.classList.toggle('hidden', !r); endpointField.classList.toggle('hidden', u); nameField.classList.toggle('hidden', !['header', 'query'].includes(f.auth.value)); f.endpoint.placeholder = r ? 'https://vendor.com/api/stock' : 'https://vendor.com/Service.asmx'; };
  protocol.addEventListener('change', sync); f.auth.addEventListener('change', sync); sync();
  const btn = h('button', { class: 'btn primary', onclick: () => busy(btn, async () => {
    const body = protocol.value === 'upload' ? { id: f.id.value, name: f.name.value, protocol: 'upload' } : { id: f.id.value, name: f.name.value, endpoint: f.endpoint.value, protocol: protocol.value };
    if (protocol.value === 'upload') { /* nothing else to send */ } else if (protocol.value === 'rest') { body.rest = { method: f.method.value, auth: { type: f.auth.value, ...(f.authName.value ? { name: f.authName.value.trim() } : {}) } }; }
    else Object.assign(body, { wsdl: f.wsdl.value, soap: { operation: f.op.value, pingOperation: f.ping.value } });
    const v = await api('POST', '/vendors', body);
    if (v.protocol === 'upload') { toast('Vendor created — now upload its stock file'); go(`#/vendor/${v.id}/overview`); } else { toast('Vendor created — now add credentials, then run auto-setup'); go(`#/vendor/${v.id}/credentials`); }
  }) }, 'Create vendor');
  mount(view, h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'Add vendor'), h('div', { class: 'sub' }, 'Pick how the vendor delivers its stock. Credentials come next; pagination and extra parameters are on the Connection tab.'))),
    h('div', { class: 'card' }, h('div', { class: 'fgrid' }, field('Vendor type', protocol), field('Vendor name', f.name), field('Id (folder name)', f.id, 'Lower-case letters, digits, hyphens. Cannot change later.'), endpointField), soapBox, restBox, btn));
}

// ---------- vendor ----------
async function vendorPage(view, id, tab) {
  const d = await api('GET', `/vendors/${id}`);
  const s = d.summary, c = d.config;
  const tabs = s.protocol === 'upload' ? [['overview', 'Overview'], ['mapping', 'Field mapping'], ['data', 'Data'], ['docs', 'Docs']] : [['overview', 'Overview'], ['connection', 'Connection'], ['credentials', 'Credentials'], ['mapping', 'Field mapping'], ['data', 'Data'], ['console', 'Console'], ['docs', 'Docs']];
  const body = h('div');
  mount(view,
    h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, s.name, ' ', badge(s.status)), h('div', { class: 'sub mono' }, (s.protocol === 'upload' ? 'File upload (no API)' : `${s.protocol === 'rest' ? 'REST' : 'SOAP'} · ${s.endpoint}`)))),
    h('div', { class: 'tabs' }, tabs.map(([k, l]) => h('button', { class: `tab${tab === k ? ' active' : ''}`, onclick: () => go(`#/vendor/${id}/${k}`) }, l))), body);
  const fn = { overview, connection, credentials, mapping, data, console: consoleTab, docs }[tab] ?? overview;
  await fn(body, d, id);
}
const reload = () => render();

// -- overview
async function overview(body, d, id) {
  const s = d.summary;
  const keys = await loadKeys();
  const steps = h('div');
  const setup = setupCard(s);
  const run = h('button', { class: 'btn primary', onclick: () => busy(run, async () => {
    const r = await api('POST', `/vendors/${id}/autosetup`);
    mount(steps, h('div', { class: `banner ${r.ok ? 'info' : 'bad'}` }, r.ok ? 'Setup complete — this vendor is live.' : 'Setup did not finish — see the failed step below.'),
      h('ul', { class: 'steps' }, r.steps.map((x) => h('li', {}, h('span', { class: `ic ${x.warn ? 'warn' : x.ok ? 'ok' : 'no'}` }, x.warn ? '!' : x.ok ? '✓' : '✕'), h('div', {}, h('strong', {}, x.name), h('div', { class: 'hint' }, x.detail))))),
      r.ok && h('button', { class: 'btn', onclick: reload }, 'Refresh page'));
    if (r.ok) { const b = document.querySelector('.head h1 .badge'); if (b) { b.className = 'badge live'; b.textContent = 'live'; } if (r.summary) { s.status = r.summary.status; s.credentials = r.summary.credentials; } setup.repaint(); }
    refreshVendors();
  }) }, 'Run auto-setup');
  const uploadCard = () => {
    const file = h('input', { type: 'file', accept: '.xlsx,.csv,.txt,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/plain' });
    const sheetIn = inp('', { placeholder: 'first sheet' });
    const status = h('select', {}, ['unverified', 'live', 'paused', 'retired'].map((x) => h('option', { value: x, selected: x === s.status }, x)));
    const note = h('p', { class: 'hint' });
    const up = h('button', { class: `btn primary${state.me.can?.upload ? ' keep' : ''}`, onclick: () => busy(up, async () => {
      const f = file.files[0];
      if (!f) { toast('Choose a file first', true); return; }
      if (f.size > 15_000_000) { toast('The file is larger than 15 MB. Split it, or remove columns you do not need.', true); return; }
      const res = await fetch(`/admin/api/vendors/${id}/upload${sheetIn.value.trim() ? `?sheet=${encodeURIComponent(sheetIn.value.trim())}` : ''}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'diacrown' }, body: await f.arrayBuffer() });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) { showLogin(); return; }
      if (!res.ok) throw new Error(data.message || `Upload failed (${res.status})`);
      toast(`${data.count.toLocaleString()} stones loaded${data.sheet ? ` from sheet "${data.sheet}"` : ''}`); refreshVendors(); reload();
    }) }, 'Upload file');
    const saveStatus = h('button', { class: 'btn', onclick: () => busy(saveStatus, async () => { await api('PUT', `/vendors/${id}`, { status: status.value }); toast('Saved'); refreshVendors(); reload(); }) }, 'Save status');
    return h('div', { class: 'card' }, h('h2', {}, 'Stock file'),
      h('p', { class: 'hint' }, 'This vendor has no API. Upload the file it sends you (Excel .xlsx or CSV). The new file replaces the current stock, and new / sold / repriced stones are recorded. If an Excel file has several sheets, the first visible one is read unless you type the sheet name below. ', s.lastFetch ? `Current stock: ${s.lastFetch.count.toLocaleString()} stones, uploaded ${ago(s.lastFetch.at)}.` : 'Nothing uploaded yet.'),
      h('div', { class: 'row' }, file, up), h('div', { class: 'row narrow' }, field('Excel sheet name (optional)', sheetIn)), note,
      h('div', { class: 'row' }, field('Status', status, 'Only live vendors appear in the combined feed.'), saveStatus));
  };
  const historyCard = () => {
    if (!state.me.can?.history) return null; // earlier versions can hold old secrets: managers and above only
    const box = h('div', { class: 'hint' }, 'Loading...');
    const restore = (v) => async () => {
      if (!window.confirm('Restore this vendor\'s settings to the version of ' + v.when + '? The current settings are kept in the list, so you can undo this.')) return;
      try { await api('POST', `/vendors/${id}/history`, { at: v.at }); toast('Settings restored'); refreshVendors(); reload(); } catch (e) { toast(e.message, true); }
    };
    (state.me.can?.history ? api('GET', `/vendors/${id}/history`) : Promise.resolve({ versions: [] })).then(({ versions }) => {
      if (!versions.length) { mount(box, 'No earlier versions yet - each change you save is kept here.'); return; }
      const rows = versions.slice(0, 10).map((v) => h('tr', {}, h('td', {}, v.when), h('td', {}, h('button', { class: 'btn small', onclick: restore(v) }, 'Restore'))));
      mount(box, h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('tbody', {}, rows))));
    }).catch(() => mount(box, 'Could not load the history'));
    return h('div', { class: 'card' }, h('h2', {}, 'Settings history'), h('p', { class: 'hint' }, 'Every change to this vendor\'s settings keeps the previous version, so a mistake can be undone. Do not type passwords or keys into "Fixed value" boxes: they would be kept in this history. Use the Credentials tab, which is never stored here.'), box);
  };
  const baseIn = inp(state.me.baseUrl || location.origin);
  const links = h('div'); const snippets = h('div');
  const paint = () => {
    const b = baseIn.value.replace(/\/$/, '');
    const rows = [['Stock feed (JSON)', `${b}/api/stock/${id}`], ['Paged', `${b}/api/stock/${id}?limit=100&offset=0`], ['Force refresh', `${b}/api/stock/${id}?refresh=1`], ['Vendor info', `${b}/api/suppliers/${id}`], ['All vendors', `${b}/api/suppliers`]];
    mount(links, rows.map(([l, u]) => h('div', { class: 'linkrow' }, h('strong', {}, l), h('code', {}, u), h('button', { class: 'btn small', onclick: () => copy(u) }, 'Copy'))));
    const curl = `curl -H "x-api-key: YOUR_API_KEY" "${b}/api/stock/${id}?limit=100"`;
    const js = `const res = await fetch("${b}/api/stock/${id}?limit=100", {\n  headers: { "x-api-key": process.env.DIACROWN_API_KEY }\n});\nconst { items, count, fetchedAt, cache } = await res.json();`;
    mount(snippets, h('div', { class: 'row' }, h('strong', {}, 'curl'), h('button', { class: 'btn small', onclick: () => copy(curl) }, 'Copy')), h('pre', {}, curl),
      h('div', { class: 'row' }, h('strong', {}, 'JavaScript (server-side)'), h('button', { class: 'btn small', onclick: () => copy(js) }, 'Copy')), h('pre', {}, js));
  };
  baseIn.addEventListener('input', paint); paint();
  mount(body,
    setup.el,
    !s.https && h('div', { class: 'banner warn' }, 'This vendor uses plain http, so its credentials travel unencrypted. Ask the vendor for https or an IP whitelist.'),
    s.credentials.some((x) => x.primary && !x.set) && h('div', { class: 'banner bad' }, 'Credentials are missing. ', h('a', { href: `#/vendor/${id}/credentials` }, 'Add them'), ' before running setup.'),
    s.lastFetch?.truncated && h('div', { class: 'banner warn' }, 'The last fetch stopped at the page limit, so the list may be incomplete. Raise “max pages” on the Connection tab.'),
    h('div', { class: 'grid g3' }, stat('Last fetch', ago(s.lastFetch?.at), s.lastFetch ? `${s.lastFetch.format} format` : 'no data yet'), stat('Items', s.lastFetch?.count?.toLocaleString() ?? '—', s.lastFetch?.pages > 1 ? `in the cache · ${s.lastFetch.pages} pages` : 'in the cache'), stat('Cache', `${Math.round(s.cacheTtlSeconds / 60)} min`, 'vendor is called at most this often')),
    d.config.protocol === 'upload' ? uploadCard() : h('div', { class: 'card' }, h('h2', {}, 'Auto-setup'), h('p', { class: 'hint' }, d.config.protocol === 'rest' ? 'Tests the login (trying every saved alternate), fetches every page, detects the data format and fields, suggests a field mapping and marks the vendor live.' : 'Tests the connection, reads the vendor’s WSDL to correct the SOAP names, tries every saved login, detects the data format and fields, and marks the vendor live.'), run, steps),

    historyCard(),
    h('div', { class: 'card' }, h('h2', {}, 'Live API links'), h('p', { class: 'hint' }, 'Your website and partners call these — never the vendor directly. Send an API key in the ', h('code', {}, 'x-api-key'), ' header.'),
      keys && !keys.keys.length && !keys.legacyEnvKey && h('div', { class: 'banner warn' }, 'No API keys yet. ', h('a', { href: '#/keys' }, 'Create one')),
      field('Public base URL of this hub', baseIn, 'Defaults to the address you are using now; set PUBLIC_BASE_URL on the server to fix it.'), links, snippets));
}

// -- connection
async function connection(body, d, id) {
  if (d.config.protocol === 'rest') return connectionRest(body, d, id);
  const c = d.config;
  const f = { name: inp(c.name), status: h('select', {}, ['unverified', 'live', 'paused', 'retired'].map((x) => h('option', { value: x, selected: x === c.status }, x))),
    endpoint: inp(c.endpoint), wsdl: inp(c.wsdl), ns: inp(c.soap?.namespace), op: inp(c.soap?.operation), act: inp(c.soap?.soapAction), res: inp(c.soap?.resultElement), ping: inp(c.soap?.pingOperation),
    ttl: inp(c.cache?.ttlSeconds, { type: 'number' }), timeout: inp(c.timeoutSeconds, { type: 'number' }), path: inp(c.response?.recordPath ?? '') };
  const paramRows = h('div');
  let params = (c.params ?? []).map((p) => ({ ...p }));
  const paintParams = () => mount(paramRows, params.map((p, i) => h('div', { class: 'row' },
    h('div', { class: 'grow' }, field(i ? '' : 'Parameter name (exact)', inp(p.name, { oninput: (e) => (p.name = e.target.value) }))),
    h('div', { class: 'grow' }, field(i ? '' : 'Secret env var', inp(p.env ?? '', { placeholder: 'e.g. VENDOR_USERNAME', oninput: (e) => (p.env = e.target.value.trim() || undefined) }))),
    h('div', { class: 'grow' }, field(i ? '' : 'Alternate env vars (comma)', inp((p.envAlt ?? []).join(','), { oninput: (e) => (p.envAlt = e.target.value.split(',').map((x) => x.trim()).filter(Boolean)) }))),
    h('button', { class: 'btn small danger', onclick: () => { params.splice(i, 1); paintParams(); } }, '✕'))));
  paintParams();
  const wsdlOut = h('div');
  const inspectBtn = h('button', { class: 'btn', onclick: () => busy(inspectBtn, async () => {
    const w = await api('POST', `/vendors/${id}/inspect`);
    mount(wsdlOut, h('div', { class: `banner ${w.found ? 'info' : 'bad'}` }, w.found ? `Found ${w.operation}. Namespace ${w.namespace}; SOAPAction ${w.soapAction}; parameters: ${w.params.map((p) => p.name).join(', ') || 'none'}.` : `Operation not found. Available: ${w.operations.join(', ')}`),
      w.found && h('button', { class: 'btn small', onclick: () => { f.ns.value = w.namespace ?? f.ns.value; f.act.value = w.soapAction ?? f.act.value; if (w.params.length === params.length) { params.forEach((p, i) => (p.name = w.params[i].name)); paintParams(); } toast('Applied to the form — press Save'); } }, 'Apply to form'));
  }) }, 'Read WSDL');
  const save = h('button', { class: 'btn primary', onclick: () => busy(save, async () => {
    await api('PUT', `/vendors/${id}`, { name: f.name.value, status: f.status.value, endpoint: f.endpoint.value, wsdl: f.wsdl.value,
      soap: { namespace: f.ns.value, operation: f.op.value, soapAction: f.act.value, resultElement: f.res.value, pingOperation: f.ping.value },
      params, cache: { ttlSeconds: Number(f.ttl.value) }, timeoutSeconds: Number(f.timeout.value), response: { recordPath: f.path.value.trim() || null } });
    toast('Saved'); reload();
  }) }, 'Save changes');
  mount(body,
    h('div', { class: 'card' }, h('h2', {}, 'Connection'), h('div', { class: 'fgrid' }, field('Name', f.name), field('Status', f.status, 'Paused / retired vendors return 503 on the public API'), field('Service URL', f.endpoint), field('WSDL URL', f.wsdl)),
      h('div', { class: 'row' }, inspectBtn, h('span', { class: 'hint' }, 'Reads the WSDL to show the exact SOAP names')), wsdlOut),
    h('div', { class: 'card' }, h('h2', {}, 'SOAP call'), h('div', { class: 'fgrid' }, field('Stock method', f.op), field('Namespace', f.ns), field('SOAPAction', f.act), field('Result element', f.res), field('Test method (no login)', f.ping),
      field('Record path (optional)', f.path, 'Only if records are nested, e.g. data.rows')),
      h('h3', {}, 'Parameters sent with the call'), h('p', { class: 'hint' }, 'In order. The secret values live in .env — set them on the Credentials tab.'), paramRows,
      h('button', { class: 'btn small', onclick: () => { params.push({ name: '', env: '' }); paintParams(); } }, '＋ Add parameter')),
    h('div', { class: 'card' }, h('h2', {}, 'Caching'), h('div', { class: 'fgrid' }, field('Cache lifetime (seconds)', f.ttl, 'Vendor is called at most this often'), field('Timeout (seconds)', f.timeout))),
    h('div', { class: 'row' }, save, h('span', { class: 'grow' }), h('button', { class: 'btn danger', onclick: async () => { if (await confirmBox('Archive vendor?', `${c.name} will stop serving stock. Its folder is moved to suppliers/_archive and can be restored by hand.`, 'Archive')) { await api('DELETE', `/vendors/${id}`); go('#/home'); } } }, 'Archive vendor')));
}

// -- REST connection editor
const csv = (v) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
function secretFields(ref, { label = 'Secret env var' } = {}) {
  return h('div', { class: 'row' },
    h('div', { class: 'grow' }, field(label, inp(ref.env ?? '', { placeholder: 'e.g. VENDOR_TOKEN', oninput: (e) => (ref.env = e.target.value.trim()) }))),
    h('div', { class: 'grow' }, field('Alternates (comma, optional)', inp((ref.envAlt ?? []).join(','), { placeholder: 'tried if the first fails', oninput: (e) => { ref.envAlt = csv(e.target.value); } }))));
}
function refList(list, { named = true, addLabel = '＋ Add' } = {}) {
  const box = h('div');
  const paint = () => mount(box, list.map((item, i) => {
    const kind = h('select', {}, [['value', 'Fixed value'], ['env', 'Secret (.env)']].map(([v, l]) => h('option', { value: v, selected: (v === 'env') === (item.env !== undefined) }, l)));
    const val = h('div', { class: 'grow' });
    const paintVal = () => mount(val, item.env !== undefined
      ? h('div', { class: 'row' }, h('div', { class: 'grow' }, inp(item.env, { placeholder: 'ENV_VAR_NAME', oninput: (e) => (item.env = e.target.value.trim()) })), h('div', { class: 'grow' }, inp((item.envAlt ?? []).join(','), { placeholder: 'alternates, comma', oninput: (e) => { item.envAlt = csv(e.target.value); } })))
      : inp(item.value ?? '', { placeholder: 'value', oninput: (e) => (item.value = e.target.value) }));
    kind.addEventListener('change', () => { if (kind.value === 'env') { item.env = item.env ?? ''; delete item.value; } else { delete item.env; delete item.envAlt; item.value = item.value ?? ''; } paintVal(); });
    paintVal();
    return h('div', { class: 'row' }, named && h('div', { class: 'grow' }, inp(item.name ?? '', { placeholder: 'name', oninput: (e) => (item.name = e.target.value) })), h('div', {}, kind), val, h('button', { class: 'btn small danger', onclick: () => { list.splice(i, 1); paint(); } }, '✕'));
  }));
  paint();
  return h('div', {}, box, h('button', { class: 'btn small', onclick: () => { list.push(named ? { name: '', value: '' } : { value: '' }); paint(); } }, addLabel));
}
const cleanList = (l) => l.filter((x) => (x.name ?? '').trim() || x.env || x.value).map((x) => ({ ...x }));

async function connectionRest(body, d, id) {
  const c = d.config, r = c.rest ?? {};
  const f = { name: inp(c.name), status: h('select', {}, ['unverified', 'live', 'paused', 'retired'].map((x) => h('option', { value: x, selected: x === c.status }, x))), endpoint: inp(c.endpoint),
    method: h('select', {}, ['GET', 'POST'].map((m) => h('option', { value: m, selected: m === (r.method ?? 'GET') }, m))), path: inp(c.response?.recordPath ?? ''),
    ttl: inp(c.cache?.ttlSeconds, { type: 'number' }), timeout: inp(c.timeoutSeconds, { type: 'number' }), rate: inp(c.rateLimit?.minIntervalSeconds ?? '', { type: 'number', placeholder: 'e.g. 300' }) };
  // --- auth
  const a = { type: r.auth?.type ?? 'none', name: r.auth?.name ?? '', prefix: r.auth?.prefix ?? (r.auth?.type === 'bearer' ? 'Bearer ' : ''), secret: { ...(r.auth?.secret ?? { env: '' }) }, user: { ...(r.auth?.user ?? { env: '' }) }, pass: { ...(r.auth?.pass ?? { env: '' }) },
    url: r.auth?.url ?? '', bodyType: r.auth?.bodyType ?? 'json', tokenPath: r.auth?.tokenPath ?? 'data.token', headerName: r.auth?.headerName ?? 'Authorization',
    fields: (r.auth?.fields ?? [{ name: 'userName', env: '' }, { name: 'password', env: '' }]).map((x) => ({ ...x })), template: r.auth?.template ? JSON.stringify(r.auth.template, null, 2) : '' };
  a.loginPrefix = r.auth?.type === 'login' ? r.auth.prefix ?? 'Bearer ' : 'Bearer '; // kept apart from the other types' prefix, so switching type cannot blank it
  const authBox = h('div');
  const authType = h('select', {}, [['none', 'None'], ['bearer', 'Bearer token'], ['basic', 'Username + password (Basic)'], ['header', 'API key in a header'], ['query', 'API key in the URL'], ['login', 'Log in first, then use the token it returns']].map(([v, l]) => h('option', { value: v, selected: v === a.type }, l)));
  const loginBody = h('select', { onchange: (e) => (a.bodyType = e.target.value) }, [['json', 'JSON body (POST)'], ['form', 'Form body (POST)'], ['header', 'Request header (GET)'], ['query', 'URL parameter (GET)']].map(([v, l]) => h('option', { value: v, selected: v === a.bodyType }, l)));
  const paintAuth = () => {
    a.type = authType.value;
    mount(authBox, a.type === 'none' && h('p', { class: 'hint' }, 'No authentication is sent.'),
      a.type === 'bearer' && [secretFields(a.secret, { label: 'Token — env var' }), field('Prefix', inp(a.prefix || 'Bearer ', { oninput: (e) => (a.prefix = e.target.value) }), 'Sent as “Authorization: <prefix><token>”')],
      a.type === 'header' && [field('Header name', inp(a.name, { placeholder: 'X-API-Key', oninput: (e) => (a.name = e.target.value.trim()) })), secretFields(a.secret, { label: 'Key — env var' }), field('Prefix (optional)', inp(a.prefix ?? '', { oninput: (e) => (a.prefix = e.target.value) }))],
      a.type === 'query' && [field('URL parameter name', inp(a.name, { placeholder: 'apikey', oninput: (e) => (a.name = e.target.value.trim()) })), secretFields(a.secret, { label: 'Key — env var' })],
      a.type === 'basic' && [secretFields(a.user, { label: 'Username — env var' }), secretFields(a.pass, { label: 'Password — env var' })],
      a.type === 'login' && [
        h('p', { class: 'hint' }, 'The hub first sends your login to the Login URL, reads a token from the reply, and sends that token with every stock request (once per refresh).'),
        field('Login URL', inp(a.url, { placeholder: 'https://vendor.example.com/api/auth/login', oninput: (e) => (a.url = e.target.value.trim()) })),
        h('div', { class: 'fgrid' }, field('How the login is sent', loginBody, 'Header / URL parameter: a GET request, e.g. a header named apiKey'), field('Where the token is in the reply', inp(a.tokenPath, { placeholder: 'data.token', oninput: (e) => (a.tokenPath = e.target.value.trim()) }), 'Dotted path, e.g. data.token (or Response.Token for an XML reply)'),
          field('Token header', inp(a.headerName, { oninput: (e) => (a.headerName = e.target.value.trim()) })), field('Token prefix', inp(a.loginPrefix, { oninput: (e) => (a.loginPrefix = e.target.value) }), 'Sent as “Authorization: Bearer <token>”')),
        h('h3', {}, 'Login fields'), h('p', { class: 'hint' }, 'Use dotted names for nested JSON, e.g. data.userName. Mark the username and password as “Secret (.env)”; their values are set on the Credentials tab.'), refList(a.fields, { addLabel: '＋ Add login field' }),
        field('Fixed JSON merged into the login body (optional)', h('textarea', { rows: 3, placeholder: '{"data":{}}', oninput: (e) => (a.template = e.target.value) }, a.template))]);
  };
  authType.addEventListener('change', paintAuth); paintAuth();
  // --- request fields
  const query = (r.query ?? []).map((x) => ({ ...x })), headers = (r.headers ?? []).map((x) => ({ ...x })), bodyFields = (r.body?.fields ?? []).map((x) => ({ ...x }));
  const bodyType = h('select', {}, [['none', 'No body'], ['json', 'JSON'], ['form', 'Form (urlencoded)']].map(([v, l]) => h('option', { value: v, selected: v === (r.body?.type ?? 'none') }, l)));
  const bodyBox = h('div');
  const bodyTpl = { text: r.body?.template ? JSON.stringify(r.body.template, null, 2) : '' };
  const pathParams = (r.pathParams ?? []).map((x) => ({ ...x }));
  const parseJson = (text, what) => { if (!text.trim()) return null; try { return JSON.parse(text); } catch { throw new Error(`${what}: fixed JSON is not valid JSON`); } };
  const paintBody = () => { bodyBox.classList.toggle('hidden', f.method.value !== 'POST'); };
  f.method.addEventListener('change', paintBody); paintBody();
  // --- pagination
  const pg = { type: r.pagination?.type ?? 'none', param: r.pagination?.param ?? '', start: r.pagination?.start ?? 1, size: r.pagination?.size ?? '', sizeParam: r.pagination?.sizeParam ?? '', nextPath: r.pagination?.nextPath ?? '', cursorParam: r.pagination?.cursorParam ?? '', in: r.pagination?.in ?? 'query', maxPages: r.pagination?.maxPages ?? 100, delayMs: r.pagination?.delayMs ?? 0 };
  const pgType = h('select', {}, [['none', 'None — one request returns everything'], ['page', 'Page number (?page=1,2,3…)'], ['offset', 'Offset (?offset=0,50,100…)'], ['next', 'Next link or cursor in the response']].map(([v, l]) => h('option', { value: v, selected: v === pg.type }, l)));
  const pgBox = h('div');
  const bind = (key, label, help, props = {}) => field(label, inp(pg[key], { oninput: (e) => (pg[key] = e.target.value), ...props }), help);
  const paintPg = () => {
    pg.type = pgType.value;
    mount(pgBox, pg.type !== 'none' && h('div', { class: 'fgrid' },
      pg.type === 'page' && bind('param', 'Page parameter', 'default: page', { placeholder: 'page' }), pg.type === 'page' && bind('start', 'First page number', '0 or 1 — usually 1', { type: 'number' }),
      pg.type === 'offset' && bind('param', 'Offset parameter', 'default: offset', { placeholder: 'offset' }),
      pg.type === 'next' && bind('nextPath', 'JSON path of the next link / cursor', 'e.g. meta.next or nextCursor', { placeholder: 'meta.next' }),
      pg.type === 'next' && bind('cursorParam', 'Cursor parameter (optional)', 'Fill in if the response holds a cursor token rather than a full link', { placeholder: 'cursor' }),
      h('label', { class: 'f' }, h('span', {}, 'Send page numbers in'), h('select', { onchange: (e) => (pg.in = e.target.value) }, [['query', 'The URL (?page=2)'], ['body', 'The JSON body ({"data":{"page":2}})']].map(([v, l]) => h('option', { value: v, selected: v === pg.in }, l))), h('small', {}, 'Body needs Method POST + JSON body. Dotted names like data.page are fine.')),
      bind('size', 'Items per page (optional)', 'Used to detect the last page', { type: 'number' }), bind('sizeParam', 'Page-size parameter (optional)', 'e.g. limit, size, per_page', { placeholder: 'limit' }),
      bind('maxPages', 'Safety limit: max pages', 'Stops runaway loops (max 1000)', { type: 'number' }), bind('delayMs', 'Pause between pages (ms)', 'Be polite to the vendor', { type: 'number' })));
  };
  pgType.addEventListener('change', paintPg); paintPg();
  mount(bodyBox, field('Body format', bodyType), field('Fixed JSON (optional)', h('textarea', { rows: 3, placeholder: '{"data":{}}', oninput: (e) => (bodyTpl.text = e.target.value) }, bodyTpl.text), 'Sent as the body; the fields below are merged into it (dotted names such as data.page build nested JSON).'), h('p', { class: 'hint' }, 'Body fields:'), refList(bodyFields, { addLabel: '＋ Add body field' }));

  const save = h('button', { class: 'btn primary', onclick: () => busy(save, async () => {
    const auth = { type: a.type };
    if (a.type === 'bearer') Object.assign(auth, { secret: a.secret, prefix: a.prefix || 'Bearer ' });
    if (a.type === 'header') Object.assign(auth, { name: a.name, secret: a.secret, prefix: a.prefix ?? '' });
    if (a.type === 'query') Object.assign(auth, { name: a.name, secret: a.secret });
    if (a.type === 'basic') Object.assign(auth, { user: a.user, pass: a.pass });
    if (a.type === 'login') Object.assign(auth, { url: a.url, bodyType: a.bodyType, fields: cleanList(a.fields), tokenPath: a.tokenPath || 'data.token', headerName: a.headerName || 'Authorization', prefix: a.loginPrefix, template: parseJson(a.template, 'Login') });
    const pagination = { type: pg.type };
    if (pg.type !== 'none') Object.assign(pagination, { in: pg.in, maxPages: Number(pg.maxPages), delayMs: Number(pg.delayMs), ...(pg.size !== '' ? { size: Number(pg.size) } : {}), ...(pg.sizeParam ? { sizeParam: pg.sizeParam } : {}) });
    if (pg.type === 'page') Object.assign(pagination, { param: pg.param || 'page', start: Number(pg.start) });
    if (pg.type === 'offset') Object.assign(pagination, { param: pg.param || 'offset' });
    if (pg.type === 'next') Object.assign(pagination, { nextPath: pg.nextPath, ...(pg.cursorParam ? { cursorParam: pg.cursorParam } : {}) });
    await api('PUT', `/vendors/${id}`, { name: f.name.value, status: f.status.value, endpoint: f.endpoint.value, cache: { ttlSeconds: Number(f.ttl.value) }, timeoutSeconds: Number(f.timeout.value), rateLimit: { minIntervalSeconds: f.rate.value === '' ? null : Number(f.rate.value) }, response: { recordPath: f.path.value.trim() || null },
      rest: { method: f.method.value, auth, pathParams: cleanList(pathParams), query: cleanList(query), headers: cleanList(headers), body: { type: f.method.value === 'POST' ? bodyType.value : 'none', fields: f.method.value === 'POST' ? cleanList(bodyFields) : [], template: f.method.value === 'POST' ? parseJson(bodyTpl.text, 'Body') : null }, pagination } });
    toast('Saved'); reload();
  }) }, 'Save changes');
  mount(body,
    h('div', { class: 'card' }, h('h2', {}, 'Connection'), h('div', { class: 'fgrid' }, field('Name', f.name), field('Status', f.status, 'Paused / retired vendors return 503 on the public API'), field('Endpoint URL', f.endpoint, 'The full address that returns the stock list'), field('Request method', f.method),
      field('Record path (optional)', f.path, 'Only if the records are nested, e.g. data.items — normally detected automatically'))),
    h('div', { class: 'card' }, h('h2', {}, 'Authentication'), h('p', { class: 'hint' }, 'Secret values live in .env — set them on the Credentials tab. Alternates are tried in order by auto-setup.'), h('div', { class: 'fgrid' }, field('Type', authType)), authBox),
    h('div', { class: 'card' }, h('h2', {}, 'Credentials in the URL path'), h('p', { class: 'hint' }, 'For vendors whose address contains the login, e.g. …/GetInventory/{username}/{password}. Put {username} and {password} in the Endpoint URL above and list them here as secrets (values are set on the Credentials tab and URL-encoded automatically).'), refList(pathParams, { addLabel: '＋ Add path credential' })),
    h('div', { class: 'card' }, h('h2', {}, 'Request details'), h('h3', {}, 'URL parameters (?name=value)'), refList(query, { addLabel: '＋ Add URL parameter' }), h('h3', {}, 'Extra headers'), refList(headers, { addLabel: '＋ Add header' }), bodyBox),
    h('div', { class: 'card' }, h('h2', {}, 'Pagination'), h('p', { class: 'hint' }, 'Only needed if the vendor returns the list in pages. Auto-setup warns you if the result looks like a single page.'), h('div', { class: 'fgrid' }, field('Type', pgType)), pgBox),
    h('div', { class: 'card' }, h('h2', {}, 'Caching'), h('div', { class: 'fgrid' }, field('Cache lifetime (seconds)', f.ttl, 'Vendor is called at most this often'), field('Timeout per request (seconds)', f.timeout), field('Minimum seconds between requests (optional)', f.rate, 'For vendors that allow only one request per N seconds (300 = every 5 minutes). Cached data is served meanwhile.'))),
    h('div', { class: 'row' }, save, h('span', { class: 'grow' }), h('button', { class: 'btn danger', onclick: async () => { if (await confirmBox('Archive vendor?', `${c.name} will stop serving stock. Its folder is moved to suppliers/_archive and can be restored by hand.`, 'Archive')) { await api('DELETE', `/vendors/${id}`); go('#/home'); } } }, 'Archive vendor')));
}

// -- credentials
function credentials(body, d, id) {
  const rows = d.summary.credentials.map((cr) => {
    const input = inp('', { type: 'password', placeholder: cr.set ? 'Set — type to replace' : 'Not set', autocomplete: 'new-password' });
    const btn = h('button', { class: 'btn small primary', onclick: () => busy(btn, async () => { if (!input.value) return toast('Enter a value first', true); await api('PUT', `/vendors/${id}/credentials`, { env: cr.env, value: input.value }); toast(`${cr.env} saved`); reload(); }) }, 'Save');
    return h('div', { class: 'linkrow' }, h('div', {}, h('code', {}, cr.env), ' ', h('span', { class: `badge ${cr.set ? 'ok' : cr.primary ? 'bad' : 'off'}` }, cr.set ? 'set' : 'missing'), !cr.primary && h('div', { class: 'hint' }, 'alternate login')), input, btn);
  });
  mount(body, h('div', { class: 'card' }, h('h2', {}, 'Credentials'),
    h('p', { class: 'hint' }, 'Stored only in the server’s .env file and never shown again — you can replace a value but not read it. If the vendor gave you two possible usernames, put the second under an alternate variable (Connection tab → “Alternate env vars”); auto-setup tries both and keeps the one that works.'), rows));
}

// -- mapping
function mapping(body, d, id) {
  const fields = d.rawFields?.length ? d.rawFields : [...new Set(d.sample.flatMap((r) => Object.keys(r)))];
  if (!fields.length) return mount(body, h('div', { class: 'banner info' }, 'No data fetched yet. Run auto-setup (Overview) or refresh data first — then the vendor’s fields appear here.'));
  const map = d.config.fieldMap ?? {};
  const inputs = {};
  const list = h('datalist', { id: 'canon' }, state.me.canonicalFields.map((x) => h('option', { value: x })));
  const rows = fields.map((fn) => { inputs[fn] = inp(map[fn] ?? '', { list: 'canon', placeholder: fn }); return h('tr', {}, h('td', {}, h('code', {}, fn)), h('td', { class: 'muted' }, String(d.sample[0]?.[fn] ?? '')), h('td', {}, inputs[fn])); });
  const save = h('button', { class: 'btn primary', onclick: () => busy(save, async () => {
    const fm = {}; for (const [k, el] of Object.entries(inputs)) if (el.value.trim() && el.value.trim() !== k) fm[k] = el.value.trim();
    await api('PUT', `/vendors/${id}`, { fieldMap: fm }); toast('Mapping saved — live feed updated'); reload();
  }) }, 'Save mapping');
  mount(body, h('div', { class: 'card' }, h('h2', {}, 'Field mapping'), h('p', { class: 'hint' }, 'Rename the vendor’s columns to your standard names. Blank = keep the vendor’s name. Changes apply immediately, no re-fetch needed.'),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { for (const [k, v] of Object.entries(d.suggested)) if (inputs[k] && !inputs[k].value) inputs[k].value = v; toast('Suggestions filled in — review and save'); } }, 'Fill in suggestions'), save),
    list, h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['Vendor field', 'Example', 'Your field'].map((t) => h('th', {}, t)))), h('tbody', {}, rows)))));
}

// -- data
async function data(body, d, id) {
  let offset = 0; const limit = 50; let q = '';
  const table = h('div'); const info = h('span', { class: 'hint' });
  const search = inp('', { placeholder: 'Search all columns…' });
  async function load() {
    try {
      const r = await api('GET', `/vendors/${id}/stock?limit=${limit}&offset=${offset}&q=${encodeURIComponent(q)}`);
      info.textContent = `${r.matches.toLocaleString()} of ${r.count.toLocaleString()} items · fetched ${ago(r.fetchedAt)} · ${r.cache}${r.warning ? ` · ⚠ ${r.warning}${r.reason ? `: ${r.reason}` : ''}` : ''}`;
      const cols = r.fields;
      mount(table, h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, cols.map((c) => h('th', {}, c)))), h('tbody', {}, r.items.map((it) => h('tr', {}, cols.map((c) => h('td', { title: cellText(it[c]) }, cellText(it[c]))))))))
        , h('div', { class: 'row' }, h('button', { class: 'btn small', disabled: offset === 0, onclick: () => { offset = Math.max(0, offset - limit); load(); } }, '← Prev'), h('button', { class: 'btn small', disabled: offset + limit >= r.matches, onclick: () => { offset += limit; load(); } }, 'Next →')));
    } catch (e) { mount(table, h('div', { class: 'banner bad' }, e.message)); }
  }
  const refresh = h('button', { class: `btn primary${d.config.protocol === 'upload' ? ' hidden' : ''}`, onclick: () => busy(refresh, async () => { await api('POST', `/vendors/${id}/refresh`); toast('Fetched from vendor'); offset = 0; await load(); }) }, 'Refresh from vendor');
  search.addEventListener('input', () => { clearTimeout(search._t); search._t = setTimeout(() => { q = search.value; offset = 0; load(); }, 250); });
  mount(body, h('div', { class: 'card' }, h('h2', {}, 'Data preview'), h('div', { class: 'row' }, h('div', { class: 'grow' }, search), refresh, h('a', { class: 'btn', href: `/admin/api/vendors/${id}/export.csv` }, 'Export CSV')), info, table));
  load();
}

// -- console (sandbox)
function consoleTab(body, d, id) {
  const c = d.config; const isRest = c.protocol === 'rest';
  const ops = isRest ? [] : [c.soap.operation, c.soap.pingOperation].filter(Boolean);
  const sel = !isRest && h('select', {}, ops.map((o) => h('option', { value: o }, o === c.soap.operation ? `${o} (stock — uses saved login)` : `${o} (connectivity test)`)));
  const out = h('div');
  const send = h('button', { class: 'btn primary', onclick: () => busy(send, async () => {
    const r = await api('POST', `/vendors/${id}/test`, isRest ? {} : { operation: sel.value });
    const reqText = r.request.preview ?? `POST ${r.request.endpoint}\nSOAPAction: "${r.request.soapAction}"\n\n${r.request.body}`;
    mount(out,
      h('h3', {}, 'Request (secrets masked)'), h('pre', {}, reqText),
      h('h3', {}, 'Response ', h('span', { class: `badge ${r.ok ? 'ok' : 'bad'}` }, r.ok ? `${r.status ? `HTTP ${r.status} · ` : 'OK · '}${r.ms} ms · ${r.rawLength.toLocaleString()} chars` : `Failed · ${r.ms} ms`)),
      r.error && h('div', { class: 'banner bad' }, r.error),
      r.paged && h('div', { class: 'banner info' }, 'This vendor is paginated — the console only fetches the first page. Use Refresh on the Data tab to fetch everything.'),
      r.parsed && (r.parsed.error ? h('div', { class: 'banner warn' }, r.parsed.error) : h('div', {}, h('p', {}, `Detected ${r.parsed.format}: ${r.parsed.count.toLocaleString()} records, fields:`), h('div', { class: 'chips' }, r.parsed.fields.map((x) => h('span', { class: 'chip' }, x))))),
      r.raw != null && h('h3', {}, 'Raw response', r.truncated && ' (first 200,000 characters)'), r.raw != null && h('pre', {}, r.raw));
  }) }, isRest ? 'Send request' : 'Send');
  mount(body, h('div', { class: 'card' }, h('h2', {}, 'Console'), h('p', { class: 'hint' }, 'A sandboxed test client: calls are made by the hub’s server with the saved credentials (never exposed to the browser), so you can test a vendor without Postman or Visual Studio.'),
    h('div', { class: 'row' }, sel && h('div', { class: 'grow' }, sel), !sel && h('div', { class: 'grow mono muted' }, `${c.rest.method} ${c.endpoint}`), send), out));
}

// -- docs
function docs(body, d, id) {
  let editing = false;
  const paint = () => {
    const area = h('textarea', {}, d.docs);
    mount(body, h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'API documentation'),
      editing ? [h('button', { class: 'btn', onclick: () => { editing = false; paint(); } }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => { try { await api('PUT', `/vendors/${id}/docs`, { text: area.value }); d.docs = area.value; editing = false; toast('Docs saved'); paint(); } catch (e) { fail(e); } } }, 'Save')]
        : h('button', { class: 'btn', onclick: () => { editing = true; paint(); } }, 'Edit')),
      editing ? area : (d.docs ? markdown(d.docs) : h('p', { class: 'hint' }, 'No documentation yet — click Edit.'))));
  };
  paint();
}

// ---------- API keys ----------
function showKey(k) {
  const pw = inp('', { type: 'password', autocomplete: 'current-password', placeholder: 'Your admin password' });
  const out = h('div', {});
  const go = async (close) => {
    try {
      const { key } = await api('POST', `/keys/${k.id}/reveal`, { password: pw.value });
      mount(out, h('pre', {}, key), h('p', { class: 'hint' }, 'Anyone with this key can read the vendors it allows. Do not paste it into chat or email.'));
      pw.closest('label')?.remove(); reveal.replaceWith(h('button', { class: 'btn primary', onclick: () => copy(key) }, 'Copy'));
    } catch (e) { toast(e.message, true); }
  };
  const reveal = h('button', { class: 'btn primary', onclick: () => go() }, 'Show key');
  modal(`API key: ${k.label}`, h('div', {}, h('p', { class: 'hint' }, 'Enter your password to show this key.'), field('Admin password', pw), out), (close) => [h('button', { class: 'btn', onclick: close }, 'Close'), reveal]);
  pw.focus();
}
async function keysPage(view) {
  const { keys, legacyEnvKey } = await api('GET', '/keys');
  const label = inp('', { placeholder: 'e.g. Diacrown website' });
  const checks = state.vendors.map((v) => h('label', { class: 'row' }, h('input', { type: 'checkbox', value: v.id, }), v.name));
  const feedOnly = h('input', { type: 'checkbox' });
  const create = h('button', { class: 'btn primary', onclick: () => busy(create, async () => {
    const picked = checks.map((l) => l.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
    const k = await api('POST', '/keys', { label: label.value, vendors: picked.length ? picked : ['*'], feedOnly: feedOnly.checked });
    modal('Copy your new API key', h('div', {}, h('p', {}, k.revealable ? 'Store it in your website’s server-side secrets. You can show it again later from this page (it asks for your admin password).' : 'Copy it now and save it (for example in 1Password): this key cannot be shown again.'), h('pre', {}, k.key)), (close) => [
      h('button', { class: 'btn', onclick: () => copy(k.key) }, 'Copy'), h('button', { class: 'btn primary', onclick: () => { close(); reload(); } }, 'Done')], { dismissible: false });
  }) }, 'Create key');
  mount(view, h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'API keys'), h('div', { class: 'sub' }, 'Keys let your website and partners read the vendor feeds. Send as the x-api-key header.'))),
    legacyEnvKey && h('div', { class: 'banner info' }, 'A legacy key is also set via the DIACROWN_API_KEY environment variable.'),
    h('div', { class: 'card' }, h('h2', {}, 'New key'), h('div', { class: 'fgrid' }, field('Label', label), h('div', {}, h('span', { class: 'hint' }, 'Limit to vendors (none ticked = all)'), checks)), h('label', { class: 'check' }, feedOnly, h('span', {}, 'Combined feed only', h('small', {}, ' — recommended for your website and partners: they can use /api/stock and /api/changes but never see vendor names or per-vendor lists.'))), create),
    h('div', { class: 'card' }, h('h2', {}, 'Existing keys'), keys.length ? h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['Label', 'Key', 'Vendors', 'Created', 'Last used', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, keys.map((k) => h('tr', {}, h('td', {}, k.label), h('td', {}, h('code', {}, `${k.prefix}…`)), h('td', {}, (k.vendors.includes('*') ? 'All' : k.vendors.join(', ')) + (k.feedOnly ? ' · feed only' : '')), h('td', {}, ago(k.createdAt)), h('td', {}, ago(k.lastUsedAt)),
        h('td', {}, k.revealable && state.me.can?.reveal ? h('button', { class: 'btn small', onclick: () => showKey(k) }, 'Show key') : h('span', { class: 'hint', title: 'Created before keys could be shown again. Create a new key and revoke this one.' }, 'can’t be shown'), ' ', h('button', { class: 'btn small danger', onclick: async () => { if (await confirmBox('Revoke key?', `Anything using “${k.label}” will stop working immediately.`, 'Revoke')) { await api('DELETE', `/keys/${k.id}`); reload(); } } }, 'Revoke')))))) : h('p', { class: 'hint' }, 'No keys yet.')));
}

// ---------- pricing & markup ----------
const MARKUP_TYPES = [['none', 'No markup'], ['percent', 'Percent (%)'], ['perCarat', 'Dollars per carat ($/ct)'], ['tiered', 'Tiered (different markup by size or price)']];
const ROUNDS = [['', 'No rounding'], ['1', 'Round up to the next $1'], ['5', 'Round up to the next $5'], ['10', 'Round up to the next $10'], ['50', 'Round up to the next $50'], ['100', 'Round up to the next $100']];
const ruleText = (r) => (r.type === 'percent' ? `+${r.value}%` : `+$${r.value}/ct`);
const markupText = (m) => {
  if (!m || m.type === 'none') return m?.floor ? `Minimum margin ${m.floor}%` : 'None';
  if (m.type === 'invalid') return 'INVALID';
  const base = m.type === 'tiered' ? `Tiered by ${m.by === 'price' ? 'price' : 'carat'} (${m.tiers.map((t) => ruleText(t)).join(', ')})` : ruleText(m);
  return base + (m.floor ? `, min ${m.floor}%` : '') + (m.round ? `, rounded up to $${m.round}` : '');
};
function markupEditor(initial) {
  const type = h('select', {}, MARKUP_TYPES.map(([v, l]) => h('option', { value: v, selected: v === initial.type }, l)));
  const value = inp(['none', 'tiered'].includes(initial.type) ? '' : initial.value, { type: 'number', min: '0', step: '0.01', placeholder: 'e.g. 15' });
  const by = h('select', {}, [['carat', 'Tiers by carat size'], ['price', 'Tiers by stone price ($)']].map(([v, l]) => h('option', { value: v, selected: v === (initial.by ?? 'carat') }, l)));
  const tiers = (initial.tiers ?? [{ upTo: 1, type: 'percent', value: '' }, { upTo: null, type: 'percent', value: '' }]).map((x) => ({ ...x }));
  const tierBox = h('div', { class: 'tiers' });
  const drawTiers = () => mount(tierBox,
    ...tiers.map((x, i) => {
      const last = i === tiers.length - 1;
      const up = last ? h('span', { class: 'hint' }, `above ${tiers.length > 1 ? (by.value === 'price' ? '$' : '') + (tiers[i - 1].upTo || '…') : 'everything'}`) : inp(x.upTo, { type: 'number', min: '0', step: '0.01', placeholder: by.value === 'price' ? 'up to $' : 'up to ct' });
      if (!last) up.addEventListener('input', () => { x.upTo = up.value === '' ? '' : Number(up.value); });
      const tp = h('select', {}, [['percent', '%'], ['perCarat', '$/ct']].map(([v, l]) => h('option', { value: v, selected: v === x.type }, l)));
      tp.addEventListener('change', () => { x.type = tp.value; });
      const vl = inp(x.value, { type: 'number', min: '0', step: '0.01', placeholder: 'markup' });
      vl.addEventListener('input', () => { x.value = vl.value === '' ? '' : Number(vl.value); });
      const rm = tiers.length > 1 && h('button', { class: 'btn small', title: 'Remove this tier', onclick: () => { tiers.splice(i, 1); drawTiers(); } }, '✕');
      return h('div', { class: 'row tier' }, h('span', { class: 'hint' }, last ? '' : 'up to'), up, tp, vl, rm);
    }),
    h('button', { class: 'btn small', onclick: () => { tiers.splice(tiers.length - 1, 0, { upTo: '', type: 'percent', value: '' }); drawTiers(); } }, '＋ Add tier'));
  const floor = inp(initial.floor ?? '', { type: 'number', min: '0', step: '0.1', placeholder: 'none' });
  const round = h('select', {}, ROUNDS.map(([v, l]) => h('option', { value: v, selected: v === String(initial.round ?? '') }, l)));
  const simple = field('Amount', value), tierWrap = h('div', {}, field('Tiers', by), tierBox);
  const sync = () => { simple.classList.toggle('hidden', !['percent', 'perCarat'].includes(type.value)); tierWrap.classList.toggle('hidden', type.value !== 'tiered'); if (type.value === 'tiered') drawTiers(); };
  type.addEventListener('change', sync); by.addEventListener('change', () => type.value === 'tiered' && drawTiers());
  const el = h('div', { class: 'medit' }, h('div', { class: 'fgrid' }, field('Type', type), simple), tierWrap,
    h('div', { class: 'fgrid' }, field('Minimum margin (%)', floor, 'Never publish a price less than this far above the vendor\'s own price (e.g. 5 when a vendor\'s agreement requires it).'), field('Rounding', round, 'Applied last, always upward.')));
  sync();
  return { el, get: () => {
    const m = { type: type.value };
    if (m.type === 'percent' || m.type === 'perCarat') m.value = value.value === '' ? '' : Number(value.value);
    if (m.type === 'tiered') { m.by = by.value; m.tiers = tiers.map((x, i) => ({ upTo: i === tiers.length - 1 ? null : x.upTo, type: x.type, value: x.value })); }
    if (floor.value !== '') m.floor = Number(floor.value);
    if (round.value !== '') m.round = Number(round.value);
    return m;
  } };
}
/** The "Currencies" card on the Pricing page: automatic rates on/off, the rate table, your own rates. */
function currencyCard(fx) {
  const edits = {};
  const srcBadge = (r) => h('span', { class: `badge ${r.source === 'manual' ? 'ok' : r.source === 'auto' ? 'off' : 'bad'}` }, r.source === 'manual' ? 'your rate' : r.source === 'auto' ? 'automatic' : 'out of date');
  const body = fx.rates.map((r) => {
    const i = inp(r.manual ?? '', { type: 'number', step: 'any', min: '0', placeholder: r.auto ? String(r.auto) : 'rate' });
    edits[r.code] = { input: i, was: r.manual };
    return h('tr', {}, h('td', {}, h('strong', {}, r.code)), h('td', {}, r.usable ? String(r.rate) : '—'), h('td', {}, srcBadge(r)), h('td', {}, i), h('td', {}, r.at ? ago(r.at) : ''));
  });
  const newCode = inp('', { placeholder: 'e.g. EUR', maxlength: '3' }), newRate = inp('', { type: 'number', step: 'any', min: '0', placeholder: '1 USD = ?' });
  const auto = h('input', { type: 'checkbox', checked: fx.auto.enabled });
  const collect = () => {
    const manual = {};
    for (const [c, e] of Object.entries(edits)) { const v = e.input.value.trim(); if (v === '' && e.was !== null) manual[c] = null; else if (v !== '' && Number(v) !== e.was) manual[c] = Number(v); }
    const code = newCode.value.trim().toUpperCase(), rate = newRate.value.trim();
    if (code || rate) { if (!code || !rate) throw new Error('To add a currency, type both its code (e.g. EUR) and its rate'); manual[code] = Number(rate); }
    return manual;
  };
  const save = h('button', { class: 'btn primary', onclick: () => busy(save, async () => {
    const manual = collect();
    const send = (force) => api('PUT', '/fx', { manual, auto: { enabled: auto.checked }, force });
    try { await send(false); } catch (e) { if (e.code === 'confirm_needed' && confirm(`${e.message}\n\nSave it anyway?`)) await send(true); else throw e; }
    toast('Currency settings saved'); reload();
  }) }, 'Save currency settings');
  const now = h('button', { class: 'btn', onclick: () => busy(now, async () => { await api('POST', '/fx/refresh'); toast('Rates updated'); reload(); }) }, 'Update now');
  const a = fx.auto;
  return h('div', { class: 'card' }, h('h2', {}, 'Currencies'),
    h('p', { class: 'hint' }, 'Your prices are worked out in US dollars. If a vendor quotes in another currency, choose it for that vendor below and its prices are converted to dollars before your markup is added. Your website can ask for any currency listed here with ', h('code', {}, '?currency=INR'), '.'),
    a.anyStale && h('div', { class: 'banner bad' }, `Some automatic rates are more than ${a.staleAfterDays} days old (they show “out of date” below), so prices that need them are paused. Update the rates, or type them in. ${a.error ?? ''}`),
    a.enabled && a.error && !a.anyStale && h('div', { class: 'banner warn' }, a.error),
    h('label', { class: 'check' }, auto, h('span', {}, 'Update rates automatically', h('small', {}, ` — ${a.provider}, about every 6 hours. A rate you type in below always wins over an automatic one.`))),
    h('p', { class: 'hint' }, a.enabled ? (a.updatedAt ? `Automatic rates updated ${ago(a.updatedAt)}${a.rateDate ? ` (rates dated ${a.rateDate})` : ''}. ` : 'Automatic rates have not been fetched yet. ') : 'Automatic updates are off. ', now),
    fx.rates.length ? h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['Currency', '1 USD buys', 'Using', 'Your own rate', 'Updated'].map((x) => h('th', {}, x)))), h('tbody', {}, body))) : h('p', { class: 'hint' }, 'No rates yet. Switch on automatic updates and press “Update now”, or add a rate by hand below.'),
    h('h3', {}, 'Add a currency'), h('div', { class: 'fgrid' }, field('Currency code', newCode), field('Rate (how many it takes to buy 1 US dollar)', newRate)),
    h('div', { class: 'row' }, save));
}

async function pricingPage(view) {
  const [data, fx] = await Promise.all([api('GET', '/pricing'), api('GET', '/fx')]);
  // --- global
  const g = markupEditor(data.global);
  const saveG = h('button', { class: 'btn primary', onclick: () => busy(saveG, async () => { await api('PUT', '/pricing', { global: g.get() }); toast('Global markup saved'); reload(); }) }, 'Save global markup');
  const pc = inp('1000', { type: 'number', min: '0' }), ct = inp('1.5', { type: 'number', min: '0', step: '0.01' }), out = h('p', { class: 'hint' });
  let seq = 0, timer;
  const preview = () => { clearTimeout(timer); timer = setTimeout(runPreview, 250); };
  const runPreview = async () => {
    if (!state.me.can?.write) { out.textContent = 'Changes to pricing need a manager or administrator.'; return; } // the preview is a POST that read-only roles cannot make
    const mine = ++seq, p = Number(pc.value), c = Number(ct.value);
    const gm = g.get();
    if ((gm.type === 'percent' || gm.type === 'perCarat') && gm.value === '') { out.textContent = 'Enter an amount to see the result.'; return; }
    try { const r = (await api('POST', '/pricing/preview', { markup: g.get(), item: { pricePerCarat: p, carat: c, totalPrice: Math.round(p * c * 100) / 100 } })).item; if (mine !== seq) return; out.textContent = `Vendor price $${p}/ct (total $${Math.round(p * c * 100) / 100}) becomes $${r.pricePerCarat}/ct (total $${r.totalPrice}) on your site.`; }
    catch (e) { if (mine === seq) out.textContent = e.message; }
  };
  for (const el of [g.el, pc, ct]) { el.addEventListener('input', preview); el.addEventListener('change', preview); }
  runPreview();
  // --- one card per vendor
  const cards = data.vendors.map((v) => {
    const own = v.pricing.mode === 'custom';
    const mode = h('select', {}, [['global', `Follow the global markup (${markupText(data.global)})`], ['custom', 'Use its own markup']].map(([val, l]) => h('option', { value: val, selected: val === v.pricing.mode }, l)));
    const ed = markupEditor(own ? v.pricing.markup : { type: 'percent', value: '' });
    const box = ed.el;
    const toggle = () => box.classList.toggle('hidden', mode.value !== 'custom');
    mode.addEventListener('change', toggle); toggle();
    const pricing = (hide) => ({ mode: v.pricing.mode, ...(v.pricing.markup ? { markup: v.pricing.markup } : {}), hide });
    const save = h('button', { class: 'btn primary', onclick: () => busy(save, async () => {
      await api('PUT', `/vendors/${v.id}`, { pricing: mode.value === 'custom' ? { mode: 'custom', markup: ed.get() } : { mode: 'global' }, currency: curSel.value });
      toast(`${v.name}: pricing saved`); reload();
    }) }, 'Save');
    const active = v.effective.type !== 'invalid' && (v.effective.type !== 'none' || v.effective.floor > 0 || v.effective.round > 0);
    const quoted = v.currency !== 'USD'; // prices are converted, so the same "unmapped / other price columns" rules apply as for a markup
    const unmapped = v.priceMapped && !v.priceMapped.pricePerCarat && !v.priceMapped.totalPrice;
    const codes = [...new Set(['USD', ...fx.common, ...fx.rates.map((r) => r.code), v.currency])].sort((x, y) => (x === 'USD' ? -1 : y === 'USD' ? 1 : x < y ? -1 : 1));
    const curSel = h('select', {}, codes.map((c) => h('option', { value: c, selected: c === v.currency }, c === 'USD' ? 'US dollars (USD)' : c)));
    return h('div', { class: 'card' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, v.name), badge(v.status), quoted && h('span', { class: 'badge off' }, `prices in ${v.currency}`), h('span', { class: `badge ${active ? 'ok' : 'off'}` }, `${markupText(v.effective)} · ${v.effective.source === 'vendor' ? 'own setting' : 'global'}`)),
      h('div', { class: 'fgrid' }, field('Markup for this vendor', mode), field('This vendor quotes prices in', curSel, 'Converted to US dollars with the rates above, before your markup.')), box,
      v.currencyProblem && h('div', { class: 'banner bad' }, `${v.currencyProblem}. This vendor’s website feed is paused until a rate is added in the Currencies card above.`),
      (active || quoted) && unmapped && h('div', { class: 'banner bad' }, 'This vendor’s price columns are not mapped to “pricePerCarat” / “totalPrice”, so the markup or currency conversion cannot be applied. The website feed for this vendor is paused (it answers “not configured yet”) until you map them in the vendor’s Field mapping tab, so nobody sees the vendor’s own prices.'),
      (active || quoted) && v.otherPriceColumns.length > 0 && h('div', { class: 'banner warn' }, h('strong', {}, 'These other price-looking columns are published unchanged: '), v.otherPriceColumns.join(', '), '. If any of them is a cost price, hide it. ',
        h('button', { class: 'btn small', onclick: async () => { try { await api('PUT', `/vendors/${v.id}`, { pricing: pricing([...v.hidden, ...v.otherPriceColumns]) }); toast('Columns hidden from the feed'); reload(); } catch (e) { fail(e); } } }, 'Hide these columns')),
      v.effective.type === 'invalid' && h('div', { class: 'banner bad' }, 'This vendor’s pricing setting is invalid, so its feed is paused. Save a valid markup below.'),
      v.staleHidden.length > 0 && h('div', { class: 'banner warn' }, `These hidden columns no longer match anything: ${v.staleHidden.join(', ')}. If a column was renamed, hide it again under its new name.`),
      v.hidden.length > 0 && h('p', { class: 'hint' }, `Hidden from the feed: ${v.hidden.join(', ')}. `, h('button', { class: 'btn small', onclick: async () => { try { await api('PUT', `/vendors/${v.id}`, { pricing: pricing([]) }); toast('Columns shown again'); reload(); } catch (e) { fail(e); } } }, 'Show them again')),
      h('div', { class: 'row' }, save));
  });
  mount(view,
    h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'Pricing & markup'), h('div', { class: 'sub' }, 'Add your margin on top of vendor prices. Your website and partners only ever receive the marked-up prices.'))),
    data.problem && h('div', { class: 'banner bad' }, h('strong', {}, 'The global pricing file has a problem, so the website feed is paused: '), data.problem, ' Save the global markup below to repair it.'),
    currencyCard(fx),
    h('div', { class: 'card' }, h('h2', {}, 'Global markup'),
      h('p', { class: 'hint' }, 'Applies to every vendor that does not have its own setting below. Added to the price per carat and the total price. Prices a vendor leaves empty or at 0 stay as they are.'),
      g.el,
      h('div', { class: 'row' }, saveG),
      h('h3', {}, 'Try it'), h('div', { class: 'fgrid' }, field('Vendor price per carat ($)', pc), field('Carat', ct)), out),
    h('h2', { class: 'sub' }, 'By vendor'), cards,
    !data.vendors.length && h('p', { class: 'hint' }, 'No vendors yet.'));
}

// ---------- activity ----------
async function feedPage(view) {
  const o = await api('GET', '/feed');
  const origin = (state.me?.baseUrl || location.origin).replace(/\/$/, '');
  const link = (p) => h('div', { class: 'row' }, h('code', { class: 'grow' }, origin + p), h('button', { class: 'btn small', onclick: () => copy(origin + p) }, 'Copy'));
  const sw = {};
  const SW = [['dedupe', 'List a certificate only once', 'If two vendors offer the same certificate, only the cheapest offer is published.'], ['requirePrice', 'Hide stones without a price', 'Stones whose vendor price is empty or 0.'],
    ['requireImage', 'Hide stones without a picture', 'Leave off unless your website needs a picture for every stone.'], ['requireCertificate', 'Hide stones without a certificate number', '']];
  const switches = SW.map(([key, label, help]) => { sw[key] = h('input', { type: 'checkbox', checked: o.settings[key] }); return h('label', { class: 'check' }, sw[key], h('span', {}, label, help && h('small', {}, ` — ${help}`))); });
  const saveSw = h('button', { class: 'btn primary', onclick: () => busy(saveSw, async () => { await api('PUT', '/feed/settings', Object.fromEntries(SW.map(([k]) => [k, sw[k].checked]))); toast('Saved'); reload(); }) }, 'Save');
  const modeSel = h('select', {}, [['images', 'Pictures only (recommended)'], ['all', 'Pictures, video files and certificate files'], ['off', 'Off — link straight to the vendor']].map(([v, l]) => h('option', { value: v, selected: o.settings.mediaProxy === v }, l)));
  const saveMode = h('button', { class: 'btn primary', onclick: () => busy(saveMode, async () => { await api('PUT', '/feed/settings', { mediaProxy: modeSel.value }); toast('Saved'); reload(); }) }, 'Save');
  const clearCache = h('button', { class: 'btn', onclick: () => busy(clearCache, async () => { await api('POST', '/feed/media/clear'); toast('Picture cache emptied'); reload(); }) }, 'Empty the cache');
  const mb = (n) => `${(n / 1e6).toFixed(n > 1e8 ? 0 : 1)} MB`;
  const rows = o.vendors.map((v) => {
    const a = inp(v.alias, { maxlength: '12' });
    const save = h('button', { class: 'btn', onclick: () => busy(save, async () => { await api('PUT', `/feed/alias/${v.id}`, { alias: a.value }); toast('Saved'); reload(); }) }, 'Save');
    const shuf = h('button', { class: 'btn small', title: 'Pick a new random name', onclick: () => busy(shuf, async () => { await api('PUT', `/feed/alias/${v.id}`, { shuffle: true }); reload(); }) }, '↻');
    return h('tr', {}, h('td', {}, v.name), h('td', {}, badge(v.status)), h('td', {}, h('div', { class: 'row narrow' }, a, save, shuf)), h('td', {}, v.inFeed ? v.items.toLocaleString() : h('span', { class: 'hint' }, v.status === 'live' ? 'no data yet' : 'only live vendors')));
  });
  const q = inp('shape=Round&carat_min=1&color=D-F&sort=price&limit=10', { placeholder: 'shape=Round&carat_min=1' });
  const out = h('div', {});
  const run = h('button', { class: 'btn', onclick: () => busy(run, async () => {
    const r = await api('GET', `/feed/preview?${q.value.replace(/^\?/, '')}`);
    mount(out, h('p', { class: 'hint' }, `${r.matches.toLocaleString()} of ${r.total.toLocaleString()} stones match. Showing ${r.items.length}.`),
      r.items.length ? h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['id', 'shape', 'carat', 'color', 'clarity', 'cut', 'lab', 'certificateNo', 'pricePerCarat', 'totalPrice'].map((x) => h('th', {}, x)))),
        h('tbody', {}, r.items.map((it) => h('tr', {}, ['id', 'shape', 'carat', 'color', 'clarity', 'cut', 'lab', 'certificateNo', 'pricePerCarat', 'totalPrice'].map((x) => h('td', {}, cellText(it[x])))))))) : null);
  }) }, 'Try it');
  const d = o.dropped;
  mount(view,
    h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'Combined feed'), h('div', { class: 'sub' }, 'All live vendors in one clean list, under neutral supplier names. Give your website these addresses (with an API key).')), h('button', { class: 'btn', onclick: reload }, 'Refresh')),
    h('div', { class: 'card' }, h('h2', {}, 'Addresses'), link('/api/stock'), link('/api/changes'), link('/api/docs'), h('p', { class: 'hint' }, `${o.total.toLocaleString()} stones in the feed right now. Left out: ${d.noPrice.toLocaleString()} without a price, ${d.duplicates.toLocaleString()} duplicate certificates${d.noImage ? `, ${d.noImage.toLocaleString()} without a picture` : ''}${d.noCertificate ? `, ${d.noCertificate.toLocaleString()} without a certificate` : ''}.`)),
    h('div', { class: 'card' }, h('h2', {}, 'Public supplier names'), h('p', { class: 'hint' }, 'The combined feed never shows a vendor\'s real name or id: stones carry this short name instead (2-12 lowercase letters or digits).'),
      h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['Vendor', 'Status', 'Public name', 'Stones in feed'].map((x) => h('th', {}, x)))), h('tbody', {}, rows)))),
    h('div', { class: 'card' }, h('h2', {}, 'Pictures, videos and certificates'),
      h('p', { class: 'hint' }, 'Links to a vendor\'s own website would show partners where a stone comes from. With this on, the feed gives links on your own address instead; the hub downloads each file once, keeps a copy and serves it. Video and certificate links that are web pages (viewers) cannot be hidden this way and stay direct.'),
      !o.media?.enabled && h('div', { class: 'banner warn' }, 'The picture proxy cannot start: the data folder is not writable.'),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Serve through this hub', modeSel)), saveMode),
      o.media?.enabled && h('p', { class: 'hint' }, `Stored copies: ${o.media.files.toLocaleString()} files, ${mb(o.media.bytes)}. Old copies are removed automatically. `, clearCache)),
    h('div', { class: 'card' }, h('h2', {}, 'Clean-up rules'), h('div', { class: 'checks' }, switches), h('div', { class: 'row' }, saveSw)),
    h('div', { class: 'card' }, h('h2', {}, 'Try a search'), h('p', { class: 'hint' }, 'The same filters your website can use. See the API page for the full list.'), h('div', { class: 'row' }, h('div', { class: 'grow' }, q), run), out));
}

async function monitorPage(view) {
  const [m, { vendors }] = await Promise.all([api('GET', '/monitor'), api('GET', '/vendors')]);
  const secret = (label, name, set, ph, help) => {
    if (!state.me.can?.channels) return h('div', { class: 'f' }, h('span', {}, label, ' ', h('span', { class: `badge ${set ? 'ok' : 'unverified'}` }, set ? 'set' : 'not set')), h('small', {}, 'Only an administrator can change where alerts are sent.'));
    const i = h('input', { type: 'password', autocomplete: 'off', placeholder: set ? 'saved - type to replace' : ph });
    const b = h('button', { class: 'btn', onclick: () => busy(b, async () => { await api('PUT', `/monitor/channel/${name}`, { value: i.value.trim() }); toast(i.value.trim() ? 'Saved' : 'Removed'); reload(); }) }, 'Save');
    return h('div', { class: 'f' }, h('span', {}, label, ' ', h('span', { class: `badge ${set ? 'ok' : 'unverified'}` }, set ? 'set' : 'not set')), h('div', { class: 'row' }, i, b), help && h('small', {}, help));
  };
  const fails = inp(m.settings.failures, { type: 'number' }), drop = inp(m.settings.dropPct, { type: 'number' });
  const test = h('button', { class: 'btn', onclick: () => busy(test, async () => { const r = await api('POST', '/monitor/test'); r.sent.length ? toast(`Test alert sent via ${r.sent.join(' and ')}`) : toast(r.errors.length ? `Not delivered: ${r.errors.join('; ')}` : 'Add an alert channel first', !r.sent.length); reload(); }) }, 'Send a test alert');
  const saveSettings = h('button', { class: 'btn', onclick: () => busy(saveSettings, async () => { await api('PUT', '/monitor/settings', { failures: Number(fails.value), dropPct: Number(drop.value) }); toast('Saved'); reload(); }) }, 'Save');
  const rows = vendors.map((v) => {
    const s = m.vendors[v.id] ?? {};
    const every = inp(v.schedule?.everyMinutes ?? '', { type: 'number', placeholder: 'off', min: 5, max: 1440 });
    const save = h('button', { class: 'btn', onclick: () => busy(save, async () => { await api('PUT', `/vendors/${v.id}`, { schedule: { everyMinutes: every.value === '' ? null : Number(every.value) } }); toast('Saved'); reload(); }) }, 'Save');
    const state = v.status !== 'live' ? h('span', { class: `badge ${v.status}` }, v.status) : !v.schedule ? h('span', { class: 'hint' }, 'manual only') : s.down ? h('span', { class: 'badge bad' }, 'failing') : s.lastOk ? h('span', { class: 'badge ok' }, 'ok') : h('span', { class: 'hint' }, 'waiting');
    const next = v.schedule && v.status === 'live' && s.nextDue ? (Date.parse(s.nextDue) <= Date.now() ? 'due now' : `in ${Math.max(1, Math.round((Date.parse(s.nextDue) - Date.now()) / 60000))} min`) : '';
    return h('tr', {}, h('td', {}, h('a', { href: `#/vendor/${v.id}` }, v.name)), h('td', {}, state), h('td', {}, h('div', { class: 'row narrow' }, every, save)), h('td', {}, s.lastOk ? ago(s.lastOk) : 'never'), h('td', {}, next), h('td', {}, s.runs ? `${s.uptimePct}% · ${s.avgMs === null ? '-' : s.avgMs < 1000 ? s.avgMs + ' ms' : (s.avgMs / 1000).toFixed(1) + ' s'}` : ''), h('td', { class: 'hint' }, s.lastError ? s.lastError.slice(0, 120) : ''));
  });
  mount(view,
    h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'Auto-refresh & alerts'), h('div', { class: 'sub' }, 'Keep every vendor\'s stock fresh in the background, and get a message when something goes wrong. Your website keeps getting the last good data meanwhile.')), h('button', { class: 'btn', onclick: reload }, 'Refresh')),
    h('div', { class: 'card' }, h('h2', {}, 'Automatic refresh'), h('p', { class: 'hint' }, 'Type how often (in minutes, 5 to 1440) each live vendor should be fetched. Leave empty for manual only. A vendor that limits requests is never called faster than it allows.'),
      h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['Vendor', 'State', 'Refresh every (min)', 'Last good refresh', 'Next', 'Uptime · speed', 'Last problem'].map((x) => h('th', {}, x)))), h('tbody', {}, rows)))),
    h('div', { class: 'card' }, h('h2', {}, 'Where alerts go'), h('p', { class: 'hint' }, 'These are stored on the server and never shown again after saving. Use one or both.'),
      h('div', { class: 'fgrid' },
        secret('Webhook address (Slack, Teams, Make, Zapier ...)', 'ALERT_WEBHOOK_URL', m.channels.webhook, 'https://hooks.example.com/...', 'Must be a public https address.'),
        h('div', {}, secret('Telegram bot token', 'TELEGRAM_BOT_TOKEN', m.channels.telegramToken, '123456789:ABC...', 'Create a bot with @BotFather in Telegram and copy its token.'), secret('Telegram chat id', 'TELEGRAM_CHAT_ID', m.channels.telegramChat, '123456789', 'Send your bot a message, then open its getUpdates page to find your chat id.'))),
      h('div', { class: 'row' }, test, h('span', { class: 'hint' }, m.channels.telegram || m.channels.webhook ? '' : 'No channel is set up yet - alerts are only recorded in the list below.'))),
    h('div', { class: 'card' }, h('h2', {}, 'When to alert'), h('div', { class: 'fgrid' }, field('Failed refreshes in a row', fails, 'Alert after this many failures (once, then again when the vendor is back).'), field('Stock drop (%)', drop, 'Alert if a refresh returns this much fewer stones than before - often a partial list from the vendor.')), saveSettings),
    h('div', { class: 'card' }, h('h2', {}, 'Recent alerts'), m.alerts.length ? h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['When', 'Alert', 'Details', 'Delivered'].map((x) => h('th', {}, x)))), h('tbody', {}, m.alerts.map((a) => h('tr', {}, h('td', {}, ago(a.at)), h('td', {}, a.title), h('td', { class: 'hint' }, (a.message ?? '').slice(0, 200)), h('td', {}, a.sent.length ? a.sent.join(', ') : a.errors.length ? h('span', { class: 'badge bad' }, 'failed') : 'not sent')))))) : h('p', { class: 'hint' }, 'Nothing yet.')));
}

async function securityPage(view) {
  const st = await api('GET', '/2fa');
  const body = h('div');
  const statusCard = h('div', { class: 'card' });
  const codesCard = (codes, intro) => h('div', { class: 'card' }, h('h2', {}, 'Your recovery codes'), h('p', { class: 'hint' }, intro),
    h('pre', { class: 'recovery' }, codes.join('\n')),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => copy(codes.join('\n')) }, 'Copy'), h('button', { class: 'btn primary', onclick: reload }, 'I have saved them')));
  const pwIn = inp('', { type: 'password', placeholder: 'Your password', autocomplete: 'current-password' });
  const codeIn = inp('', { placeholder: '6-digit code', autocomplete: 'one-time-code' });
  const start = h('button', { class: 'btn primary', onclick: () => busy(start, async () => {
    const r = await api('POST', '/2fa/begin', { password: pwIn.value });
    const spaced = r.secret.match(/.{1,4}/g).join(' ');
    const confirmIn = inp('', { placeholder: '6-digit code', autocomplete: 'one-time-code' });
    const go2 = h('button', { class: 'btn primary', onclick: () => busy(go2, async () => {
      const c = await api('POST', '/2fa/enable', { code: confirmIn.value });
      statusCard.classList.add('hidden');
      mount(body, h('div', { class: 'banner info' }, 'Two-factor login is now on.'), codesCard(c.recoveryCodes, 'Keep these somewhere safe, such as your password manager. Each works once and is your only way in if you lose your phone. They are shown only now.'));
    }) }, 'Turn on');
    statusCard.classList.add('hidden');
    mount(body, h('div', { class: 'card' }, h('h2', {}, 'Set up your authenticator app'),
      h('ol', { class: 'steps2' },
        h('li', {}, 'Install an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy or 1Password all work).'),
        h('li', {}, 'In the app choose "Add account" → "Enter a setup key" and type this key (spaces do not matter). Account name: Diacrown Stock Hub, type: time-based.'),
        h('li', {}, 'Type the 6-digit code the app now shows, to prove it works.')),
      h('pre', { class: 'recovery' }, spaced), h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => copy(r.secret) }, 'Copy key')),
      field('Code from the app', confirmIn), go2));
  }) }, 'Set up');
  const dis = h('button', { class: 'btn danger', onclick: () => busy(dis, async () => {
    if (!await confirmBox('Turn off two-factor login?', 'Signing in will need only the password again.', 'Turn off')) return;
    await api('POST', '/2fa/disable', { password: pwIn.value, code: codeIn.value }); toast('Two-factor login is off'); reload();
  }) }, 'Turn off');
  const regen = h('button', { class: 'btn', onclick: () => busy(regen, async () => {
    const c = await api('POST', '/2fa/recovery', { password: pwIn.value, code: codeIn.value });
    statusCard.classList.add('hidden');
    mount(body, codesCard(c.recoveryCodes, 'The old codes no longer work. Keep these somewhere safe; each works once.'));
  }) }, 'Make new recovery codes');
  mount(statusCard, h('h2', {}, 'Two-factor login ', h('span', { class: `badge ${st.enabled ? 'ok' : 'warn'}` }, st.enabled ? 'on' : 'off')),
    h('p', { class: 'hint' }, st.enabled ? `Signing in needs your password and a code from your authenticator app. ${st.recoveryLeft} recovery code${st.recoveryLeft === 1 ? '' : 's'} left.` : 'Recommended once the hub is on the internet. With it, a stolen or guessed password alone cannot open the console.'),
    field('Your password', pwIn, 'Needed for every change on this page.'),
    st.enabled ? h('div', {}, field('Current code from the app', codeIn), h('div', { class: 'row' }, regen, dis)) : h('div', { class: 'row' }, start));
  const mine = state.me.user?.role !== 'owner' && state.me.user;
  const cur = inp('', { type: 'password', autocomplete: 'current-password' }), n1 = inp('', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 12 characters' }), n2 = inp('', { type: 'password', autocomplete: 'new-password' });
  const chg = h('button', { class: 'btn keep', onclick: () => busy(chg, async () => {
    if (n1.value !== n2.value) throw new Error('The two new passwords do not match');
    await api('POST', '/account/password', { current: cur.value, password: n1.value }); cur.value = n1.value = n2.value = ''; toast('Password changed. Other devices are signed out.');
  }) }, 'Change password');
  const pwCard = mine && h('div', { class: 'card keep' }, h('h2', {}, 'Your password'), h('p', { class: 'hint' }, 'Changing it signs you out everywhere else.'), field('Current password', cur), field('New password', n1), field('Repeat new password', n2), chg);
  mount(view, h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'Security'), h('div', { class: 'sub' }, 'Protect your sign-in with a second step.'))), pwCard, statusCard, body);
  view.classList.add('keep'); // everyone may manage their own sign-in, even a read-only role
}

// ---------- team & roles (owner and admins) ----------
async function teamPage(view) {
  const { users, roles } = await api('GET', '/users');
  const mine = inp('', { type: 'password', placeholder: 'Your password', autocomplete: 'current-password' });
  const owner = state.me.user?.role === 'owner';
  const roleSel = (value) => h('select', { disabled: value === 'admin' && !owner }, Object.keys(roles).filter((k) => k !== 'admin' || owner || value === 'admin').map((k) => h('option', { value: k, selected: k === value }, k)));
  const roleHelp = h('dl', { class: 'roles' }, Object.entries(roles).flatMap(([k, d]) => [h('dt', {}, h('span', { class: `badge role-${k}` }, k)), h('dd', {}, d)]));
  const ask = async (title, text, ok) => { if (!mine.value) throw new Error('Type your own password at the top of this page first'); return confirmBox(title, text, ok); };
  const reload = () => teamPage(view);
  const nu = inp('', { placeholder: 'lowercase, e.g. priya', autocapitalize: 'none' }), nn = inp('', { placeholder: 'Full name' }), nr = roleSel('viewer'), np = inp('', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 12 characters' });
  const add = h('button', { class: 'btn primary', onclick: () => busy(add, async () => {
    if (!mine.value) throw new Error('Type your own password at the top of this page first');
    await api('POST', '/users', { username: nu.value, name: nn.value, role: nr.value, password: np.value, yourPassword: mine.value }); toast('Person added'); reload();
  }) }, 'Add person');
  const rows = users.map((u) => {
    const sel = roleSel(u.role);
    const save = h('button', { class: 'btn small', onclick: () => busy(save, async () => { if (sel.value === u.role) return toast('No change'); if (!await ask('Change role?', `${u.username} becomes ${sel.value} and is signed out everywhere.`, 'Change')) return; await api('PUT', `/users/${u.id}`, { role: sel.value, yourPassword: mine.value }); toast('Role changed'); reload(); }) }, 'Save role');
    const reset = h('button', { class: 'btn small', onclick: () => busy(reset, async () => {
      if (!mine.value) throw new Error('Type your own password at the top of this page first');
      const pw = window.prompt(`New password for ${u.username} (at least 12 characters). They are signed out everywhere.`); if (!pw) return;
      if (!await ask('Reset password?', `${u.username} must use the new password from now on.`, 'Reset')) return;
      await api('POST', `/users/${u.id}/password`, { password: pw, yourPassword: mine.value }); toast('Password reset. Tell them the new password privately.');
    }) }, 'Reset password');
    const tfa = u.twoFactor && h('button', { class: 'btn small', onclick: () => busy(tfa, async () => { if (!await ask('Turn off their two-factor?', `${u.username} lost their phone and codes. They can set it up again after signing in.`, 'Turn off')) return; await api('POST', `/users/${u.id}/reset-2fa`, { yourPassword: mine.value }); toast('Two-factor turned off for them'); reload(); }) }, 'Reset 2FA');
    const del = h('button', { class: 'btn small danger', onclick: () => busy(del, async () => { if (!await ask('Remove this person?', `${u.username} is signed out at once and cannot sign in again.`, 'Remove')) return; await api('DELETE', `/users/${u.id}`, { yourPassword: mine.value }); toast('Removed'); reload(); }) }, 'Remove');
    return h('tr', {}, h('td', {}, h('b', {}, u.username), h('div', { class: 'hint' }, u.name)), h('td', {}, sel), h('td', {}, h('span', { class: `badge ${u.twoFactor ? 'ok' : 'warn'}` }, u.twoFactor ? '2FA on' : '2FA off')), h('td', {}, u.role === 'admin' && !owner ? h('span', { class: 'hint' }, 'Only the owner changes administrators') : u.self ? h('span', { class: 'hint' }, 'This is you: use Security') : h('div', { class: 'acts' }, save, reset, tfa, del)));
  });
  mount(view, h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'Team & roles'), h('div', { class: 'sub' }, 'Give staff their own sign-in with just the access they need. You (the owner) always keep the main login.'))),
    h('div', { class: 'card' }, field('Your password', mine, 'Needed to add, change or remove people. It is checked every time and never stored in the page.'), h('h2', {}, 'What each role can do'), roleHelp),
    h('div', { class: 'card' }, h('h2', {}, 'People'), users.length ? h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['Person', 'Role', 'Two-factor', ''].map((x) => h('th', {}, x)))), h('tbody', {}, rows))) : h('p', { class: 'hint' }, 'No team members yet. Add the first one below.')),
    h('div', { class: 'card' }, h('h2', {}, 'Add a person'), h('div', { class: 'fgrid' }, field('Username', nu), field('Name', nn), field('Role', nr), field('First password', np, 'Tell them privately; they can change it under Security. Ask admins and managers to turn on two-factor.')), add));
}

async function activityPage(view) {
  const [{ events }, { entries }] = await Promise.all([api('GET', '/events'), state.me.can?.audit ? api('GET', '/audit').catch(() => ({ entries: [] })) : Promise.resolve({ entries: null })]);
  mount(view, h('div', { class: 'head' }, h('div', { class: 't' }, h('h1', {}, 'Activity log'), h('div', { class: 'sub' }, 'Recent fetches, tests, setups and changes (kept in memory since the last restart).')), h('button', { class: 'btn', onclick: reload }, 'Refresh')),
    h('div', { class: 'card' }, events.length ? h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['When', 'Type', 'Vendor', 'Result', 'Detail', 'ms'].map((t) => h('th', {}, t)))),
      h('tbody', {}, events.map((e) => h('tr', {}, h('td', {}, ago(e.ts)), h('td', {}, e.kind), h('td', {}, e.vendor ?? ''), h('td', {}, e.ok === undefined ? '' : h('span', { class: `badge ${e.ok ? 'ok' : 'bad'}` }, e.ok ? 'ok' : 'failed')), h('td', {}, e.detail), h('td', {}, e.ms ?? '')))))) : h('p', { class: 'hint' }, 'Nothing yet.')),
    state.me.can?.backup && h('div', { class: 'card' }, h('h2', {}, 'Backup'), h('p', { class: 'hint' }, 'Download all vendors, their documents, pricing, public names and alert settings as one file. It does not contain passwords, API keys or the stock itself (the server\'s daily backup covers those).'),
      h('a', { class: 'btn', href: '/admin/api/backup', download: '' }, 'Download settings backup')),
    entries && h('div', { class: 'card' }, h('h2', {}, 'Who did what'), h('p', { class: 'hint' }, 'Every change made in this console and every sign-in attempt, kept on the server (the address and the person). Request contents and passwords are never recorded.'),
      entries.length ? h('div', { class: 'scroll' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['When', 'Who', 'Address', 'Action', 'Result'].map((x) => h('th', {}, x)))),
        h('tbody', {}, entries.map((e) => h('tr', {}, h('td', {}, ago(e.at)), h('td', {}, e.user ?? (e.tried ? `? ${e.tried}` : '')), h('td', {}, e.ip), h('td', {}, h('code', {}, `${e.method} ${e.path}`)), h('td', {}, h('span', { class: `badge ${e.status < 400 ? 'ok' : 'bad'}` }, e.status < 400 ? 'ok' : `refused (${e.status})`))))))) : h('p', { class: 'hint' }, 'Nothing yet.')));
}

boot();
