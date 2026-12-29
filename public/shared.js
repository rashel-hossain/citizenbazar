// Used by both the browser and the server: starting catalogue, default settings and the price calculation.
(function (root) {
const CATS = ['Rice, atta & dal', 'Oil & spices', 'Meat & fish', 'Vegetables & fruit', 'Dairy, tea & snacks', 'Home & care', 'Kitchen & Cooking Appliances'];
const MENU = CATS.filter(c => c !== 'Home & care'); // Home & care items stay in the monthly bag, search and All
const isAppliance = p => !!p.nodisc; // no package discount, not counted in package minimums, not repeated on reorder
// stock: a number when the shop counts this product, otherwise null (never runs out)
const most = p => p.stock == null ? Infinity : +(Math.floor(p.stock / p.step + 1e-9) * p.step).toFixed(2), soldOut = p => most(p) <= 0;
const SIZES = [['Small', '2-3 people'], ['Family', '4-5 people'], ['Large', '6+ people']];
const SETTINGS = {
  whatsapp: '8801759524916', facebook: 'https://www.facebook.com/citizenbazar', instagram: 'https://www.instagram.com/citizenbazar', youtube: 'https://www.youtube.com/@citizenbazar',
  monthlyOff: 3, monthlyOffMin: 3000, monthlyMin: 1500,
  weeklyOff: 2, weeklyOffMin: 1000, weeklyMin: 700,
  shopMin: 500, officeFee: 0, homeFee: 60, outFee: 130, freeOver: 5000, districts: ['Dhaka'], hours: '', demo: 1
};
// id|name|Bangla|search words|category|unit|step|price|drawing|colour|monthly S,M,L|weekly S,M,L      (demo prices)
const PRODUCTS = `miniket|Miniket rice|মিনিকেট চাল|chal|0|kg|5|80|sack|#c8201f|15,25,40|
chinigura|Chinigura rice|চিনিগুঁড়া চাল|polao chal|0|kg|1|140|sack|#2f7a4a|1,2,3|
atta|Atta 2 kg|আটা|ata flour|0|pack|1|110|pack|#c98b2b|2,3,4|
maida|Maida 1 kg|ময়দা|moida flour|0|pack|1|70|pack|#2f6fa8||
masur|Masur dal|মসুর ডাল|dal lentil|0|kg|1|140|pack|#e0692a|2,3,4|
mug|Mug dal|মুগ ডাল|dal moong|0|kg|1|170|pack|#d3a514|1,1,2|
chola|Chola|ছোলা|chickpea|0|kg|1|110|pack|#8a5a2b||
soy5|Soybean oil 5 L|সয়াবিন তেল|tel soyabean|1|bottle|1|950|jug|#f6bd22|1,1,2|
soy1|Soybean oil 1 L|সয়াবিন তেল|tel soyabean|1|bottle|1|195|bottle|#f6bd22|0,2,0|
mustard|Mustard oil 500 ml|সরিষার তেল|shorisha tel|1|bottle|1|170|bottle|#b9770e|1,1,1|
salt|Salt 1 kg|লবণ|lobon|1|pack|1|42|pack|#2f7fb8|1,2,3|
sugar|Sugar|চিনি|chini|1|kg|1|115|pack|#d4588a|1,2,3|
turmeric|Turmeric powder 200 g|হলুদ গুঁড়া|holud moshla|1|pack|1|100|jar|#e59a0c|1,1,2|
chilli|Chilli powder 200 g|মরিচ গুঁড়া|morich moshla|1|pack|1|110|jar|#c8201f|1,1,2|
coriander|Coriander powder 200 g|ধনিয়া গুঁড়া|dhonia moshla|1|pack|1|70|jar|#9a8a3c|1,1,2|
cumin|Cumin 100 g|জিরা|jira moshla|1|pack|1|90|jar|#7a4e25|1,1,2|
chicken|Broiler chicken|ব্রয়লার মুরগি|murgi meat|2|kg|1|190|chicken|#f0b98c||1,2,3
sonali|Sonali chicken|সোনালি মুরগি|murgi meat|2|kg|1|300|chicken|#d99250||
beef|Beef|গরুর মাংস|goru mangsho meat|2|kg|1|780|meat|#b3262b||1,1,2
rui|Rui fish|রুই মাছ|mach|2|kg|1|360|fish|#8ba6b5||1,1,2
tilapia|Tilapia|তেলাপিয়া মাছ|mach fish|2|kg|1|220|fish|#6f7f8c||0,1,1
pangas|Pangas|পাঙ্গাস মাছ|mach fish|2|kg|1|200|fish|#a9b4bd||
prawn|Prawn 500 g|চিংড়ি মাছ|chingri mach|2|pack|1|450|prawn|#ee8a5f||
onion|Onion|পেঁয়াজ|peyaj|3|kg|1|80|onion|#a63a62|3,5,8|
garlic|Garlic|রসুন|roshun|3|kg|1|200|onion|#e4dccb|1,1,2|
ginger|Ginger|আদা|ada|3|kg|1|200|potato|#d6a85c|1,1,1|
potato|Potato|আলু|alu|3|kg|1|30|potato|#c99a55|5,8,12|
brinjal|Brinjal|বেগুন|begun shobji|3|kg|1|70|long|#5d2a6e||1,1,2
tomato|Tomato|টমেটো|tometo shobji|3|kg|1|80|round|#e2382e||1,1,2
gourd|Bottle gourd|লাউ|lau shobji|3|piece|1|60|long|#9cc255||1,1,2
spinach|Red spinach|লাল শাক|lal shak shobji|3|bunch|1|20|leaf|#9c2752||2,3,4
greenchilli|Green chilli 250 g|কাঁচা মরিচ|kacha morich|3|pack|1|40|chilli|#3f8f3a||1,1,2
lemon|Lemon, 4 pieces|লেবু|lebu|3|set|1|40|round|#a8c938||1,1,2
banana|Banana, 12 pieces|কলা|kola fruit|3|dozen|1|110|banana|#f5cf2e||
eggs|Eggs, 12 pieces|ডিম|dim|4|dozen|1|140|eggs|#f0cda6||
milk|Milk powder 500 g|গুঁড়া দুধ|dudh|4|pack|1|430|tin|#2f7fb8|1,1,2|
tea|Tea 400 g|চা পাতা|cha|4|pack|1|230|pack|#7a1f1f|1,1,2|
noodles|Noodles, 8 packs|নুডলস|noodles|4|pack|1|160|pack|#e8a013|1,1,2|
semai|Semai 200 g|সেমাই|shemai|4|pack|1|45|pack|#b6652a||
biscuit|Biscuits|বিস্কুট|biskut|4|pack|1|60|pack|#a8461f||
muri|Muri 500 g|মুড়ি|puffed rice|4|pack|1|60|sack|#4b7fa5||
detergent|Detergent 1 kg|কাপড় ধোয়ার পাউডার|powder|5|pack|1|160|pack|#5b3a9c|1,2,2|
dishbar|Dishwash bar|বাসন ধোয়ার বার|bashon|5|piece|1|45|bar|#4f9e4a|2,3,4|
soap|Bath soap|গোসলের সাবান|saban|5|piece|1|65|bar|#e58aa6|3,4,6|
toothpaste|Toothpaste|টুথপেস্ট|paste|5|piece|1|130|tube|#d23a3a|1,1,2|
tissue|Toilet tissue|টয়লেট টিস্যু|tissue|5|roll|1|25|roll|#d9d4cc|4,4,6|
gasstove|Gas stove, 2 burner|গ্যাসের চুলা|gas chula stove cooker|6|piece|1|3200|stove|#8d99a3||
induction|Induction cooker|ইন্ডাকশন চুলা|induction chula electric cooker|6|piece|1|3500|hob|#2f7fb8||
infrared|Infrared cooker|ইনফ্রারেড চুলা|infrared chula electric cooker|6|piece|1|3300|hob|#d8452e||
multipot|Oraimo MultiPot 6L|মাল্টি কুকার|multi cooker pressure|6|piece|1|4599|cooker|#3c4650||
ricecooker|Rice cooker 1.8 L|রাইস কুকার|rice cooker chal bhat|6|piece|1|2600|cooker|#c8201f||
microwave|Microwave oven 20 L|মাইক্রোওয়েভ ওভেন|microwave convection oven|6|piece|1|9500|oven|#4a5560||
eoven|Electric oven 25 L|ইলেকট্রিক ওভেন|electric oven baking cake|6|piece|1|6000|oven|#9a3b2a||
airfryer|Philips NA461/00 air fryer, 10L dual basket|এয়ার ফ্রায়ার|air fryer philips|6|piece|1|22000|fryer|#2b3138||
blender|Walton WBL-15GM75N mixer grinder, 750W|ব্লেন্ডার ও গ্রাইন্ডার|blender mixer grinder walton juicer|6|piece|1|5290|blender|#c8201f||
toaster|Toaster, 2 slice|টোস্টার|toaster bread|6|piece|1|1800|toaster|#8d99a3||
rotimaker|Roti maker|রুটি মেকার|roti ruti maker|6|piece|1|2800|roti|#3c4650||
kettle|Electric kettle 1.8 L|ইলেকট্রিক কেটলি|kettle ketli water heater cha|6|piece|1|1100|kettle|#2f7fb8||
coffeemaker|Coffee maker|কফি মেকার|coffee maker|6|piece|1|3500|coffee|#5b3a26||
hood|Kitchen hood|কিচেন হুড|kitchen hood chimney exhaust|6|piece|1|9000|hood|#8d99a3||`.split('\n').map((l, i) => {
  const [id, name, bn, kw, cat, unit, step, price, art, color, m, w] = l.split('|'), t = s => s ? s.split(',').map(Number) : [0, 0, 0];
  return { id, name, bn, kw, cat: CATS[cat], unit, step: +step, price: +price, art, color, img: '', monthly: t(m), weekly: t(w), active: true, sort: i, nodisc: +cat === 6 };
});
const MAXBAGS = 10, TITLES = { monthly: 'Monthly bag', weekly: 'Weekly bag', shop: 'Regular shopping' };
// cart = {monthly:{size,items:{id:qty}}, weekly:{size,items}, shop:{items}}
// district matters for home delivery only: outside Dhaka has its own fee and no free delivery
function quote(cart, products, s, place, district) {
  const byId = new Map(products.map(p => [p.id, p])), sections = [], errors = [], used = {};
  for (const key of ['monthly', 'weekly', 'shop']) {
    const c = cart && cart[key]; if (!c || typeof c.items !== 'object' || !c.items) continue;
    const lines = [], n = key === 'shop' || c.n === undefined ? 1 : c.n; // n = how many of the same bag
    if (!Number.isInteger(n) || n < 1 || n > MAXBAGS) { errors.push(`Choose 1 to ${MAXBAGS} bags.`); continue; }
    for (const [id, q] of Object.entries(c.items)) {
      if (!q) continue;
      const p = byId.get(id);
      if (!p || !p.active) { errors.push(`${p ? p.name : 'A product'} is not available now. Please remove it.`); continue; }
      if (typeof q !== 'number' || !(q > 0) || q > p.step * 200 || Math.abs(q / p.step - Math.round(q / p.step)) > 1e-9) { errors.push(`Check the quantity of ${p.name}.`); continue; }
      used[id] = (used[id] || 0) + q * n;
      lines.push({ id, name: p.name, unit: p.unit, q: +(q * n).toFixed(2), each: q, price: p.price, sum: Math.round(p.price * q) * n });
    }
    if (!lines.length) continue;
    lines.sort((a, b) => byId.get(a.id).sort - byId.get(b.id).sort);
    const sub = lines.reduce((a, l) => a + l.sum, 0), food = lines.reduce((a, l) => a + (isAppliance(byId.get(l.id)) ? 0 : l.sum), 0), pct = s[key + 'Off'] || 0;
    const off = pct && food >= s[key + 'OffMin'] * n ? Math.round(food / n * pct / 100) * n : 0;
    const size = key === 'shop' ? null : ([0, 1, 2].includes(c.size) ? c.size : 1);
    sections.push({ key, size, n, title: size === null ? TITLES[key] : `${TITLES[key]}, ${SIZES[size][1]}${n > 1 ? ` × ${n}` : ''}`, lines, sub, off });
    if (key !== 'shop' && food / n < s[key + 'Min']) errors.push(`${TITLES[key]} needs at least ৳${s[key + 'Min']} of groceries. Add ৳${s[key + 'Min'] - food / n} more.`);
  }
  for (const id in used) { const p = byId.get(id); if (p.stock != null && used[id] > p.stock + 1e-9) errors.push(soldOut(p) ? `${p.name} is out of stock. Please remove it.` : `Only ${most(p)} ${p.unit} of ${p.name} left. Please lower the quantity.`); } // counted over all bags together
  const sub = sections.reduce((a, x) => a + x.sub, 0), off = sections.reduce((a, x) => a + x.off, 0);
  if (!sections.length && !errors.length) errors.push('Your cart is empty.');
  if (sections.length === 1 && sections[0].key === 'shop' && sub < s.shopMin) errors.push(`Regular orders start at ৳${s.shopMin}. Add ৳${s.shopMin - sub} more.`);
  const ship = !sections.length ? 0 : place === 'home' ? (district && district !== 'Dhaka' ? s.outFee : sub - off >= s.freeOver ? 0 : s.homeFee) : s.officeFee;
  return { sections, sub, off, ship, total: sub - off + ship, errors };
}
const phone = v => { const d = String(v || '').replace(/[০-৯]/g, x => '০১২৩৪৫৬৭৮৯'.indexOf(x)).replace(/[\s\-+()]/g, '').replace(/^88/, ''); return /^01[3-9]\d{8}$/.test(d) ? d : null; };
const api = { CATS, MENU, isAppliance, SIZES, SETTINGS, PRODUCTS, TITLES, MAXBAGS, quote, phone, most, soldOut };
if (typeof module === 'object' && module.exports) module.exports = api; else root.Bazar = api;
})(typeof self === 'undefined' ? this : self);
