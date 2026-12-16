// Suggests Diacrown field names for a supplier's columns (editable in the UI; nothing is applied silently).
const DICT = {
  stockId: 'stockid stockno stoneid stoneno stone packetno packet refno ref reference sku id stock',
  shape: 'shape shp',
  carat: 'carat carats cts ct weight size',
  color: 'color colour col',
  clarity: 'clarity purity clar',
  cut: 'cut cutgrade make',
  polish: 'polish pol',
  symmetry: 'symmetry sym symm',
  fluorescence: 'fluorescence fluor fluo flour fl fluorescent',
  lab: 'lab laboratory',
  certificateNo: 'certno certificate certificateno certnumber certificatenumber reportno report',
  rapPrice: 'rap rapprice rapaport',
  discount: 'disc discount discountpct rapdisc',
  pricePerCarat: 'pricepercarat priceperct ppc rate pricect pcarat price',
  totalPrice: 'total totalprice totalamt totalamount amount value netvalue',
  measurements: 'meas measurement measurements',
  depthPct: 'depth depthpct depthpercent',
  tablePct: 'table tablepct tablepercent',
  imageUrl: 'image imageurl photo photourl imagelink',
  videoUrl: 'video videourl v360 videolink',
  location: 'location loc country city',
  status: 'status availability avail',
};
const LOOKUP = new Map();
for (const [canon, words] of Object.entries(DICT)) for (const w of words.split(' ')) LOOKUP.set(w, canon);
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function suggestMapping(fields) {
  const out = {}, used = new Set(), have = new Set(fields);
  for (const f of fields) {
    const canon = LOOKUP.get(norm(f));
    if (canon && canon !== f && have.has(canon)) continue; // never overwrite a column the vendor already calls that
    if (canon && !used.has(canon)) { used.add(canon); if (canon !== f) out[f] = canon; else used.add(f); }
  }
  return out;
}
export const CANONICAL_FIELDS = Object.keys(DICT);
