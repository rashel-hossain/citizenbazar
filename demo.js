// Runs the shop with invented sample orders, in its own folder (data-demo), on this computer only. Your real data is not touched.
process.env.DATA_DIR ||= require('node:path').join(__dirname, 'data-demo'); process.env.HOST ||= '127.0.0.1'; process.env.DEMO = '1'; process.env.ADMIN_PASSWORD ||= 'demo1234';
const server = require('./server.js'), db = server.db, { PRODUCTS, SETTINGS, quote } = require('./public/shared.js');
console.log(`DEMO with sample orders. Username: admin  Password: ${process.env.ADMIN_PASSWORD}\nSample customer for the shop login: 01300000007, password demo1234`);
if (!db.prepare('SELECT count(*) n FROM orders').get().n) {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = l => l[Math.floor(rnd() * l.length)];
  const zones = [['Dhaka', 46], ['Gazipur', 12], ['Narayanganj', 11], ['Chattogram', 9], ['Cumilla', 5], ['Sylhet', 4], ['Mymensingh', 3], ['Rajshahi', 3], ['Khulna', 3], ['Bogura', 2], ['Tangail', 2]], bag = zones.flatMap(([z, n]) => Array(n).fill(z));
  const st = { ...SETTINGS, districts: zones.map(z => z[0]) }, names = 'Arif Hossain,Nusrat Jahan,Tanvir Ahmed,Farzana Akter,Imran Kabir,Sadia Islam,Mahmud Hasan,Rumana Haque,Shakil Rahman,Tania Sultana,Zahid Karim,Mitu Begum'.split(',');
  const people = Array.from({ length: 90 }, (_, i) => ({ name: names[i % 12], phone: '01300000' + String(i).padStart(3, '0'), district: pick(bag), monthly: rnd() < .6 })), now = Date.now(), DAY = 864e5;
  const base = (k, s) => Object.fromEntries(PRODUCTS.filter(p => p[k][s]).map(p => [p.id, p[k][s]])), list = [];
  db.exec('BEGIN');
  for (const p of PRODUCTS) db.prepare('UPDATE products SET cost=? WHERE id=?').run(Math.round(p.price * (p.nodisc ? .92 : .87) * 10) / 10, p.id);
  db.prepare('INSERT INTO settings(k,v) VALUES(?,?)').run('districts', JSON.stringify(st.districts));
  for (let i = 0; i < 420; i++) {
    const c = pick(people.slice(0, 20 + Math.floor(i / 6))), at = now - Math.floor((1 - Math.sqrt((i + rnd()) / 420)) * 360 * DAY) - Math.floor(rnd() * 6 * 36e5), kind = c.monthly ? pick(['monthly', 'monthly', 'weekly', 'shop']) : pick(['weekly', 'shop', 'shop']), size = pick([0, 1, 1, 2]), cart = {};
    if (kind === 'shop') { cart.shop = { items: {} }; for (let j = 0; j < 5; j++) { const p = pick(PRODUCTS.filter(p => !p.nodisc)); cart.shop.items[p.id] = p.step * pick([1, 2, 3]); } if (rnd() < .14) cart.shop.items[pick(['kettle', 'ricecooker', 'blender', 'multipot'])] = 1; cart.shop.items.soy5 = 1; } else cart[kind] = { size, items: base(kind, size) };
    const place = c.district === 'Dhaka' && rnd() < .5 ? 'office' : 'home'; list.push({ c, at, kind, cart, place, bill: quote(cart, PRODUCTS, st, place, c.district) });
  }
  list.sort((a, b) => a.at - b.at).forEach((o, i) => { const age = (now - o.at) / DAY, status = age < 1.5 ? 'new' : age < 3 ? 'confirmed' : age < 4 ? 'packed' : age < 5 ? 'on the way' : rnd() < .05 ? 'cancelled' : 'delivered';
    db.prepare('INSERT INTO orders(code,idem,created,status,name,phone,place,address,slot,pay,note,kind,cart,bill,total,remind,district) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('CB-D' + String(i + 1).padStart(5, '0'), 'demo' + i, o.at, status, o.c.name, o.c.phone, o.place, o.place === 'office' ? 'Floor 4' : 'Sample address, ' + o.c.district, 'Friday', 'Cash on delivery', '', o.kind, JSON.stringify(o.cart), JSON.stringify(o.bill), o.bill.total, o.kind !== 'shop' && age < 30 && status !== 'cancelled' ? o.at + (o.kind === 'monthly' ? 25 : 5) * DAY : null, o.c.district); });
  const h = server.hashPw('demo1234'); for (const c of people.slice(0, 25)) { const id = db.prepare('INSERT INTO accounts(phone,name,hash,created) VALUES(?,?,?,?)').run(c.phone, c.name, h, now - 200 * DAY).lastInsertRowid; db.prepare('UPDATE orders SET acct=? WHERE phone=?').run(id, c.phone); }
  [['Sample manager', 'changed product Soybean oil 5 L', 30], ['Sample manager', 'created category Kitchen & Cooking Appliances', 20], ['Sample staff', 'set order CB-D00418 to confirmed', 5], ['Sample staff', 'updated prices of order CB-D00419', 2]].forEach(([w, t, h]) => db.prepare('INSERT INTO activity(at,who,what) VALUES(?,?,?)').run(now - h * 36e5, w, t));
  db.exec('COMMIT');
}
