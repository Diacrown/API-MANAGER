// `npm run demo`: runs the hub against a MOCK vendor in a throw-away folder so you can click through the console.
// All credentials below are fake demo values.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-akarsh.js';
import { startRestMock, FAKE } from './mock-rest.js';
import { createHub } from '../src/hub.js';
import { createServer } from '../src/server.js';
import { createKeys } from '../src/keys.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diacrown-demo-'));
const { url } = await startMock({ port: Number(process.env.MOCK_PORT ?? 9001) });
// First username is deliberately wrong so you can watch auto-setup fall back to the alternate one.
const env = { ADMIN_PASSWORD: 'demo', AKARSH_USERNAME: 'wrong-first-guess', AKARSH_USERNAME_ALT: 'demo-user', AKARSH_PASSWORD: 'demo-pass' };
fs.mkdirSync(path.join(dir, 'suppliers'));
const hub = createHub({ suppliersDir: path.join(dir, 'suppliers'), snapshotDir: path.join(dir, 'snap'), envFile: path.join(dir, '.env'), env });
hub.create({ id: 'akarsh-demo', name: 'Akarsh Exports (demo mock)', endpoint: url, wsdl: `${url}?WSDL`, soap: { operation: 'GetWebStock', pingOperation: 'HelloWorld' },
  params: [{ name: 'username', env: 'AKARSH_USERNAME', envAlt: ['AKARSH_USERNAME_ALT'] }, { name: 'password', env: 'AKARSH_PASSWORD' }] });
// A REST vendor too: the first token is wrong on purpose (auto-setup falls back to the alternate); results come in pages of 50.
const rest = await startRestMock({ port: Number(process.env.MOCK_REST_PORT ?? 9002), rows: 180 });
env.RESTGEMS_TOKEN = 'wrong-first-token'; env.RESTGEMS_TOKEN_ALT = FAKE.token;
hub.create({ id: 'restgems-demo', name: 'Rest Gems (demo mock)', protocol: 'rest', endpoint: `${rest.base}/v1/page`,
  rest: { method: 'GET', auth: { type: 'bearer', secret: { env: 'RESTGEMS_TOKEN', envAlt: ['RESTGEMS_TOKEN_ALT'] } }, pagination: { type: 'page', param: 'page', size: 50, sizeParam: 'size' } } });
const keys = createKeys({ file: path.join(dir, 'keys.json') });
const port = Number(process.env.PORT ?? 8787);
createServer({ hub, env, keys }).listen(port, '127.0.0.1', () => console.log(`DEMO on http://127.0.0.1:${port}/admin/  (password: demo)  mock vendor at ${url}`));
