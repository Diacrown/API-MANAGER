#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHub } from './hub.js';
import { createServer } from './server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
{ // process.loadEnvFile needs Node 20.12+; without it .env would be silently ignored
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 20 || (maj === 20 && min < 12)) { console.error(`Node.js ${process.versions.node} is too old. Please install the current LTS (20.12 or newer) from https://nodejs.org/en/download`); process.exit(1); }
}
process.on('unhandledRejection', (e) => console.error('Unexpected error (the hub keeps running):', e));
try { process.loadEnvFile(process.env.ENV_FILE || path.join(ROOT, '.env')); } catch {}

const [cmd, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const arg = rest.find((a) => !a.startsWith('--'));
const hub = createHub();

const usage = `Usage: node src/cli.js <command>
  list                       all suppliers + whether their credentials are set
  inspect <id>               read the supplier WSDL: namespace, SOAPAction, exact parameter names
  fetch <id> [--refresh] [--raw] [--limit=N]
                             fetch stock (cached). --raw saves the untouched supplier response to data/raw/
  serve [--open]             start the admin console + vendor API (--open also opens your browser)
  reset-2fa [owner|<user id>]  turn two-factor login off for everyone (or one person) - lost phone and recovery codes. Needs access to the server
  compare [id...]            compare the saved stock of vendors field by field (read-only; counts and percentages only)
  docs                       regenerate docs/SUPPLIERS.md`;

try {
  if (cmd === 'list') {
    console.table(hub.list().map((s) => ({ id: s.id, name: s.name, status: s.status, https: s.https, creds: s.credentials.every((c) => c.set) ? 'set' : 'MISSING' })));
  } else if (cmd === 'inspect' && arg) {
    console.log(JSON.stringify(await hub.inspect(arg), null, 2));
  } else if (cmd === 'fetch' && arg) {
    if (flags.has('--raw')) {
      const raw = await hub.fetchRaw(arg);
      fs.mkdirSync(path.join(ROOT, 'data', 'raw'), { recursive: true });
      const file = path.join(ROOT, 'data', 'raw', `${arg}-${new Date().toISOString().replace(/[:.]/g, '-')}.${typeof raw === 'string' ? 'txt' : 'json'}`);
      fs.writeFileSync(file, typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2));
      console.log(`Saved raw response (${fs.statSync(file).size} bytes) -> ${file}`);
    } else {
      const limit = Number(rest.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 5);
      const { items, ...meta } = await hub.getStock(arg, { force: flags.has('--refresh') });
      console.log(JSON.stringify(meta, null, 2));
      console.log(`First ${Math.min(limit, items.length)} of ${items.length} items:`);
      console.log(JSON.stringify(items.slice(0, limit), null, 2));
    }
  } else if (cmd === 'serve') {
    const { writeEnvVar } = await import('./envfile.js');
    const crypto = await import('node:crypto');
    const { spawn } = await import('node:child_process');
    const port = Number(process.env.PORT ?? 8787), host = process.env.HOST ?? '127.0.0.1';
    const local = ['127.0.0.1', 'localhost', '::1'].includes(host);
    const url = `http://${local ? 'localhost' : host}:${port}/admin/`;
    const openBrowser = () => {
      if (!flags.has('--open')) return;
      const [c, a] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
      try { spawn(c, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch {}
    };
    if (!process.env.ADMIN_PASSWORD && (!local || process.env.PUBLIC_BASE_URL)) {
      // Public interface: never leave setup open to strangers - generate a password instead.
      const pw = crypto.randomBytes(12).toString('base64url');
      process.env.ADMIN_PASSWORD = pw;
      try { writeEnvVar(process.env.ENV_FILE || path.join(ROOT, '.env'), 'ADMIN_PASSWORD', pw); } catch {}
      console.log(`No ADMIN_PASSWORD was set - generated one and saved it to .env:\n  ${pw}\n`);
    }
    const srv = createServer({ hub });
    srv.on('error', async (e) => {
      if (e.code !== 'EADDRINUSE') { console.error(`Error: ${e.message}`); process.exitCode = 1; return; }
      const mine = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).then((j) => j?.ok === true, () => false);
      if (mine) { console.log(`Diacrown Stock Hub is already running: ${url}`); openBrowser(); process.exitCode = 0; }
      else { console.error(`Port ${port} is used by another program. Close it, or choose another port by adding PORT=8788 to the .env file.`); process.exitCode = 1; }
    });
    srv.listen(port, host, () => {
      console.log(`Diacrown Stock Hub is running\n  Admin console : ${url}\n  Vendor API    : http://${local ? 'localhost' : host}:${port}/api/stock/<vendor-id>   (needs an API key created in the console)\n\nKeep this window open - closing it stops the hub.`);
      srv.monitor?.start();
      if (!process.env.ADMIN_PASSWORD) console.log('\nFirst run: the browser will ask you to choose an admin password.');
      if (!local) console.log('NOTE: listening on a public interface - put HTTPS (a reverse proxy) in front of this.');
      openBrowser();
    });
  } else if (cmd === 'reset-2fa') {
    const dir = process.env.DATA_DIR || path.join(ROOT, 'data');
    let only = process.argv[3]; // optional: a team member's id, or "owner"; with none (or "all"), everyone's two-factor is reset
    if (only === 'all') only = undefined;
    if (only !== undefined && !/^(owner|[0-9a-f]{16})$/.test(only)) { console.error(`"${only}" is not "owner", "all" or a team member's id (the 16 letters/digits in the data folder's 2fa-<id>.json file name).`); process.exit(1); }
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^2fa(-[0-9a-f]{16})?\.json$/.test(f) && (!only || f === (only === 'owner' ? '2fa.json' : `2fa-${only}.json`))) : [];
    if (!files.length) { console.log(only ? `No two-factor setup found for "${only}".` : 'Two-factor login was not set up.'); process.exit(only ? 1 : 0); }
    for (const f of files) { console.log(`Removing ${path.join(dir, f)}`); fs.rmSync(path.join(dir, f), { force: true }); }
    console.log('Two-factor login is now off for them (a running hub notices within a moment, no restart needed). Sign in with the password, then turn it on again under Security.');
  } else if (cmd === 'compare') {
    const { analyse, render } = await import('./compare.js');
    const known = hub.list();
    const bad = rest.filter((a) => a.startsWith('-'));
    if (bad.length) { console.log('Usage: node src/cli.js compare [vendor-id ...]\nWith no ids it compares every vendor that has saved stock. It only reads saved data: no vendor is called and nothing is changed.'); process.exit(bad.every((a) => a === '--help' || a === '-h') ? 0 : 1); }
    const ids = rest;
    const unknown = ids.filter((i) => !known.some((v) => v.id === i));
    if (unknown.length) { console.error(`Unknown vendor id: ${unknown.join(', ')}\nKnown ids: ${known.map((v) => v.id).join(', ')}`); process.exit(1); }
    const reports = {}, names = {}, live = [], none = [], trouble = [];
    for (const v of known) {
      if (ids.length && !ids.includes(v.id)) continue;
      try {
        const got = hub.stonesFor(v.id);
        if (!got) { none.push(v.name); continue; }
        if (got.unreadable) { trouble.push(`${v.name}: its saved data could not be read (damaged file?). Run auto-setup again.`); continue; }
        reports[v.id] = analyse(got.items); names[v.id] = `${got.name}${got.status === 'live' ? '' : ` [${got.status}]`}`;
        if (got.status === 'live') live.push(v.id);
      } catch (e) { trouble.push(`${v.name}: could not be compared (${e.message})`); }
    }
    const refIds = live.length >= 2 ? live : Object.keys(reports); // vendors that are not live are measured against the live ones, never the reverse
    const notes = [...(none.length ? [`No saved stock yet (run auto-setup): ${none.join(', ')}`] : []), ...trouble];
    console.log(render(reports, names, { refIds }) + (notes.length ? `\nNOT INCLUDED\n  ${notes.join('\n  ')}\n` : ''));
  } else if (cmd === 'docs') {
    const rows = hub.list().map((s) => `| ${s.name} | \`${s.id}\` | ${s.status} | ${s.protocol} | ${s.https ? 'https' : '**http (insecure)**'} | [API.md](../${s.docs}) |`);
    fs.writeFileSync(path.join(ROOT, 'docs', 'SUPPLIERS.md'),
      `# Supplier index\n\n_Generated by \`node src/cli.js docs\` from each \`suppliers/*/supplier.json\`. Do not edit by hand._\n\n` +
      `| Supplier | id | Status | Protocol | Transport | Docs |\n|---|---|---|---|---|---|\n${rows.join('\n')}\n`);
    console.log('Wrote docs/SUPPLIERS.md');
  } else {
    console.log(usage);
    process.exitCode = cmd ? 1 : 0;
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
}
