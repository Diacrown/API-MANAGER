// Suggests Diacrown field names for a supplier's columns (editable in the UI; nothing is applied silently).
// Each list is in priority order: if a vendor has several columns that could mean the same thing (e.g. a list "Rate" and a "NetRate"),
// the one named earliest in its list wins, and the others keep their own names.
const DICT = {
  stockId: 'stockid stockno stoneid stoneno finishno loatno lotno packetno packet refno ref reference sku stone id stock',
  shape: 'shape shp',
  carat: 'carat carats cts ct weight crtvvt size',
  color: 'color colour col',
  clarity: 'clarity purity clar clr',
  cut: 'cut cutgrade make',
  polish: 'polish pol',
  symmetry: 'symmetry sym symm',
  fluorescence: 'fluorescence fluor fluo flour fl fluorescent fluorescenceintensity fluorintensity',
  lab: 'lab laboratory',
  certificateNo: 'certno certino certificateno certnumber certificatenumber reportno report certificate',
  certificateUrl: 'certificateurl certurl certiurl certlink certificatelink certificateimage certimg certpdf',
  rapPrice: 'rapprice rapaport rapaportprice listprice rap',
  discount: 'discount disc discountpct discper rapdisc rapnetdiscountpct rapnetdiscount',
  pricePerCarat: 'netrate dcaret rapnetprice pricepercarat priceperct ppc pricect pcarat price rate',
  totalPrice: 'netvalue netdollar totalprice total totalamt totalamount amount value',
  measurements: 'meas measurement measurements',
  length: 'length',
  width: 'width',
  depth: 'depth height', // millimetres
  depthPct: 'depthpct depthpercent depthper totaldepth totaldepthpct', // percent of diameter (about 55-70)
  tablePct: 'tablepct tablepercent tableper table',
  ratio: 'ratio lwratio',
  crownAngle: 'crownangle crownavg',
  crownHeight: 'crownheight',
  pavilionAngle: 'pavilionangle pavangle pavillionangle',
  pavilionDepth: 'paviliondepth pavilliondepth pavilionheight pavillionheight pavdepth',
  girdle: 'girdle',
  keyToSymbols: 'keytosymbols keytosymbol ktsview',
  inscription: 'inscription laserinscription',
  comments: 'comments comment remarks membercomments certcomment',
  imageUrl: 'imageurl image photo photourl imagelink imgurl diamondimage diamondimg',
  videoUrl: 'videourl diamondvideo video v360 videolink vidurl videos jsonvideolink mp4videolink',
  location: 'location loc country city',
  status: 'status availability avail stnstatus stonestatus',
};
const LOOKUP = new Map(); // word -> { canon, rank }
for (const [canon, words] of Object.entries(DICT)) words.split(' ').forEach((w, rank) => { if (!LOOKUP.has(w)) LOOKUP.set(w, { canon, rank }); });
export const normName = (s) => String(s).toLowerCase().replace(/%/g, 'pct').replace(/[^a-z0-9]/g, '');
const norm = (s) => s.toLowerCase().replace(/%/g, 'pct').replace(/[^a-z0-9]/g, ''); // "Depth %" is the percentage, not the millimetre depth

export function suggestMapping(fields) {
  const have = new Set(fields), best = new Map(), out = {};
  for (const f of fields) {
    const hit = LOOKUP.get(norm(f));
    if (!hit) continue;
    const cur = best.get(hit.canon);
    if (!cur || hit.rank < cur.rank) best.set(hit.canon, { field: f, rank: hit.rank });
  }
  for (const [canon, { field }] of best) {
    if (field === canon || have.has(canon)) continue; // already called that, or a different column already has that name: never overwrite
    out[field] = canon;
  }
  return out;
}
export const PRICE_WORDS = new Set(['pricePerCarat', 'totalPrice', 'rapPrice', 'discount'].flatMap((k) => DICT[k].split(' ')));
export const CANONICAL_FIELDS = Object.keys(DICT);
