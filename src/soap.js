// Minimal SOAP 1.1 client for ASMX-style services (no heavy dependencies).
import { XMLParser } from 'fast-xml-parser';
import { fetchSameHost } from './http.js';

const NAME_RE = /^[A-Za-z_][\w.-]*$/;
const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const arr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

export class SoapError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'SoapError';
    Object.assign(this, extra);
  }
}

export function buildEnvelope({ namespace, operation, params }) {
  for (const n of [operation, ...params.map((p) => p.name)]) {
    if (!NAME_RE.test(n)) throw new SoapError(`Invalid XML name in supplier config: "${n}"`);
  }
  const body = params.map((p) => `<${p.name}>${esc(p.value)}</${p.name}>`).join('');
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
    `xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<soap:Body><${operation} xmlns="${esc(namespace)}">${body}</${operation}></soap:Body></soap:Envelope>`
  );
}

const envParser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false });

/** Calls a SOAP operation and returns the content of its result element (string or parsed object). */
export async function callSoap({ endpoint, namespace, operation, soapAction, resultElement, params, timeoutMs = 120000, fetchImpl = fetch }) {
  const envelope = buildEnvelope({ namespace, operation, params });
  let res;
  try {
    res = await fetchSameHost(fetchImpl, endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${soapAction}"` },
      body: envelope,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (e.redirect) throw new SoapError(e.message, { status: e.status });
    throw new SoapError(`Could not reach ${endpoint}: ${e.cause?.code || e.message}`, { cause: e });
  }
  const text = await res.text();
  // Some vendors answer the SOAP call with plain JSON (no envelope at all). A SOAP reply always starts with "<", so JSON is told apart
  // BEFORE any XML reading: a stray "<" inside one stone's comment must not break the whole refresh.
  if (res.ok && /^[[{]/.test(text.replace(/^\uFEFF/, '').trimStart())) return text;
  let doc;
  try {
    doc = envParser.parse(text);
  } catch {
    throw new SoapError(`HTTP ${res.status}: response was not XML: ${text.slice(0, 200)}`, { status: res.status });
  }
  const body = doc?.Envelope?.Body;
  if (body?.Fault) {
    throw new SoapError(`SOAP fault: ${body.Fault.faultstring ?? 'unknown'}`, { status: res.status, fault: body.Fault });
  }
  if (!res.ok) throw new SoapError(`HTTP ${res.status} from supplier: ${text.slice(0, 200)}`, { status: res.status });
  const response = body?.[`${operation}Response`];
  if (response === undefined) throw new SoapError(`No ${operation}Response in reply: ${text.slice(0, 200)}`);
  const result = response?.[resultElement ?? `${operation}Result`];
  return result === undefined || result === null ? '' : result;
}

const wsdlParser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, attributeNamePrefix: '@_' });

/** Reads a WSDL and reports the operation's namespace, SOAPAction and exact parameter names. */
export async function inspectWsdl({ wsdlUrl, operation, timeoutMs = 30000, fetchImpl = fetch }) {
  let res;
  try { res = await fetchSameHost(fetchImpl, wsdlUrl, { signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { if (e.redirect) throw new SoapError(e.message, { status: e.status }); throw e; }
  if (!res.ok) throw new SoapError(`WSDL request failed: HTTP ${res.status}`);
  const defs = wsdlParser.parse(await res.text())?.definitions;
  if (!defs) throw new SoapError('That URL did not return a WSDL document');
  const namespace = defs['@_targetNamespace'];
  const elements = arr(arr(defs.types?.schema)[0]?.element);
  const el = elements.find((e) => e['@_name'] === operation);
  const params = arr(el?.complexType?.sequence?.element).map((p) => ({ name: p['@_name'], type: p['@_type'] }));
  let soapAction;
  for (const b of arr(defs.binding)) {
    const op = arr(b.operation).find((o) => o['@_name'] === operation);
    if (op?.operation?.['@_soapAction'] !== undefined) {
      soapAction = op.operation['@_soapAction'];
      break;
    }
  }
  const operations = elements.map((e) => e['@_name']).filter((n) => n && !n.endsWith('Response'));
  return { namespace, operation, found: Boolean(el), soapAction, params, operations };
}
