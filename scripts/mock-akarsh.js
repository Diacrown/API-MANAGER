// A stand-in for a vendor's ASMX service, used by `npm run demo` and by tests. NOT the real Akarsh service.
import http from 'node:http';

const NS = 'http://tempuri.org/';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const wsdl = () => `<?xml version="1.0" encoding="utf-8"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:s="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:tns="${NS}" targetNamespace="${NS}">
<wsdl:types><s:schema elementFormDefault="qualified" targetNamespace="${NS}">
<s:element name="GetWebStock"><s:complexType><s:sequence><s:element minOccurs="0" maxOccurs="1" name="UserName" type="s:string"/><s:element minOccurs="0" maxOccurs="1" name="Password" type="s:string"/></s:sequence></s:complexType></s:element>
<s:element name="GetWebStockResponse"><s:complexType><s:sequence><s:element minOccurs="0" maxOccurs="1" name="GetWebStockResult" type="s:string"/></s:sequence></s:complexType></s:element>
<s:element name="HelloWorld"><s:complexType/></s:element>
<s:element name="HelloWorldResponse"><s:complexType><s:sequence><s:element minOccurs="0" name="HelloWorldResult" type="s:string"/></s:sequence></s:complexType></s:element>
</s:schema></wsdl:types>
<wsdl:binding name="GetStockSoap" type="tns:GetStockSoap"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
<wsdl:operation name="GetWebStock"><soap:operation soapAction="${NS}GetWebStock" style="document"/></wsdl:operation>
<wsdl:operation name="HelloWorld"><soap:operation soapAction="${NS}HelloWorld" style="document"/></wsdl:operation></wsdl:binding></wsdl:definitions>`;

const SHAPES = ['Round', 'Oval', 'Princess', 'Cushion', 'Emerald', 'Pear'];
const COLORS = 'DEFGHIJ'.split(''), CLAR = ['IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2'], GRADE = ['EX', 'VG', 'G'], FLUO = ['NON', 'FNT', 'MED'];
export function makeStock(n) {
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  return Array.from({ length: n }, (_, i) => {
    const carat = +(0.3 + rnd() * 3).toFixed(2), rap = Math.round(2000 + carat * 3200), disc = -Math.round(rnd() * 40);
    const ppc = Math.round(rap * (1 + disc / 100));
    return `<Stock><Stock_ID>AK${String(1000 + i)}</Stock_ID><Shape>${pick(SHAPES)}</Shape><Carat>${carat}</Carat><Color>${pick(COLORS)}</Color><Clarity>${pick(CLAR)}</Clarity><Cut>${pick(GRADE)}</Cut><Pol>${pick(GRADE)}</Pol><Sym>${pick(GRADE)}</Sym><Flour>${pick(FLUO)}</Flour><Lab>${pick(['GIA', 'IGI'])}</Lab><Cert_No>${2100000000 + i * 37}</Cert_No><Rap_Price>${rap}</Rap_Price><Disc>${disc}</Disc><Price_Per_Carat>${ppc}</Price_Per_Carat><Total_Amt>${Math.round(ppc * carat)}</Total_Amt><Depth>${(58 + rnd() * 6).toFixed(1)}</Depth><Table>${(55 + rnd() * 7).toFixed(0)}</Table><Location>${pick(['Mumbai', 'Hong Kong', 'Surat'])}</Location><Image_URL>https://example.com/img/AK${1000 + i}.jpg</Image_URL></Stock>`;
  }).join('');
}

export function startMock({ port = 0, user = 'demo-user', pass = 'demo-pass', rows = 250 } = {}) {
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/xml; charset=utf-8');
    if (req.method === 'GET') return res.end(wsdl());
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const wrap = (op, inner) => `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${op}Response xmlns="${NS}"><${op}Result>${esc(inner)}</${op}Result></${op}Response></soap:Body></soap:Envelope>`;
      if (body.includes('<HelloWorld')) return res.end(wrap('HelloWorld', 'Hello World'));
      const u = body.match(/<UserName>(.*?)<\/UserName>/)?.[1], p = body.match(/<Password>(.*?)<\/Password>/)?.[1];
      if (u !== user || p !== esc(pass)) return res.end(wrap('GetWebStock', 'Invalid user name or password'));
      res.end(wrap('GetWebStock', `<NewDataSet>${makeStock(rows)}</NewDataSet>`));
    });
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}/GetStock.asmx` })));
}
