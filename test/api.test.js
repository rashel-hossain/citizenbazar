const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-')); process.env.PORT = 0; process.env.ADMIN_PASSWORD = 'test-pass';
const server = require('../server.js'), { quote, PRODUCTS, SETTINGS } = require('../public/shared.js');
let cookie = ''; const call = async (u, b) => { const r = await fetch(`http://localhost:${server.address().port}/api/${u}`, { method: b ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: b && JSON.stringify(b) }); return { s: r.status, j: await r.json(), h: r.headers }; };
test.before(() => server.listening || new Promise(r => server.once('listening', r))); test.after(() => server.close());
const items = Object.fromEntries(PRODUCTS.filter(p => p.monthly[1]).map(p => [p.id, p.monthly[1]])), cart = { monthly: { size: 1, items } }, total = quote(cart, PRODUCTS, SETTINGS, 'office').total;
const ord = x => ({ idem: 'a1', name: 'Test', phone: '01712345678', place: 'office', address: 'Floor 3', cart, expected: total, repeat: true, ...x }); let code;
test('order, repeat click, tracking', async () => {
  const a = await call('orders', ord()); assert.equal(a.s, 200); code = a.j.code; assert.equal(a.j.total, total);
  assert.equal((await call('orders', ord())).j.code, code);
  assert.equal((await call('track', { code, phone: '+8801712345678' })).j.status, 'new'); assert.equal((await call('track', { code, phone: '01812345678' })).s, 404);
});
test('bad orders are refused', async () => {
  assert.equal((await call('orders', ord({ idem: 'b', expected: 1 }))).s, 409);
  for (const c of [{}, { shop: { items: { tea: -5 } } }, { shop: { items: { tea: 1.5 } } }, { shop: { items: { nope: 1 } } }, { shop: { items: { salt: 1 } } }]) assert.equal((await call('orders', ord({ idem: 'c' + JSON.stringify(c), cart: c }))).s, 400);
  assert.equal((await call('orders', ord({ idem: 'd', phone: '123' }))).s, 400);
});
test('appliances get no package discount and do not count towards the package minimum', () => {
  const a = quote({ monthly: { size: 1, items: { ...items, airfryer: 1 } } }, PRODUCTS, SETTINGS, 'office'), b = quote(cart, PRODUCTS, SETTINGS, 'office');
  assert.equal(a.total - b.total, 22000); assert.equal(a.off, b.off);
  assert.equal(quote({ monthly: { size: 1, items: { airfryer: 1 } } }, PRODUCTS, SETTINGS, 'office').errors.length, 1);
  assert.equal(quote({ shop: { items: { kettle: 1 } } }, PRODUCTS, SETTINGS, 'office').errors.length, 0);
});
test('admin needs a password, and buying prices stay private', async () => {
  assert.equal((await call('admin/data')).s, 401); assert.equal((await call('login', { password: 'no' })).s, 401);
  cookie = (await call('login', { password: 'test-pass' })).h.get('set-cookie').split(';')[0];
  const d = (await call('admin/data')).j, p = d.products.find(p => p.id === 'miniket'); assert.equal(d.orders.length, 1);
  assert.equal((await call('admin/product', { ...p, price: 90, cost: 75 })).s, 200);
  const pub = (await call('catalog')).j.products.find(p => p.id === 'miniket'); assert.equal(pub.price, 90); assert.ok(!('cost' in pub));
  await call('admin/order', { id: d.orders[0].id, reprice: true }); await call('admin/order', { id: d.orders[0].id, status: 'confirmed' });
  const t = (await call('track', { code, phone: '01712345678' })).j; assert.equal(t.status, 'confirmed'); assert.ok(t.total > total);
  assert.equal((await call('admin/settings', { homeFee: 80 })).s, 200); assert.equal((await call('catalog')).j.settings.homeFee, 80);
});
test('groups limit what a user sees and does', async () => {
  const owner = cookie, own = (await call('admin/data')).j, gid = n => own.groups.find(g => g.name === n).id;
  assert.equal((await call('admin/user', { username: 'mina', name: 'Mina', password: 'secret-123', grp: gid('Order staff'), active: true })).s, 200);
  assert.equal((await call('admin/user', { username: 'short', name: 'S', password: 'x', grp: gid('Viewer'), active: true })).s, 400);
  cookie = ''; assert.equal((await call('login', { username: 'mina', password: 'bad' })).s, 401);
  cookie = (await call('login', { username: 'mina', password: 'secret-123' })).h.get('set-cookie').split(';')[0];
  const d = (await call('admin/data')).j; assert.ok(d.orders && d.customers.length === 1); for (const k of ['products', 'users', 'groups', 'settings']) assert.ok(!(k in d), k);
  assert.ok(!JSON.stringify(d).includes('"cost":75')); assert.ok(!JSON.stringify(d).includes('hash'));
  for (const u of ['product', 'category', 'group', 'user', 'settings', 'photo']) assert.equal((await call('admin/' + u, {})).s, 403, u); assert.equal((await call('admin/dashboard')).s, 403);
  assert.equal((await call('admin/password', { old: 'secret-123', password: 'secret-456' })).s, 200); const mina = cookie;
  cookie = owner; const uid = (await call('admin/data')).j.users[0].id;
  await call('admin/group', { name: 'HR', perms: ['users.edit', 'orders.edit'] }); const hr = (await call('admin/data')).j.groups.find(g => g.name === 'HR'); assert.deepEqual(hr.perms, ['orders.view', 'orders.edit', 'users.edit']);
  await call('admin/user', { username: 'hr1', name: 'HR', password: 'secret-123', grp: hr.id, active: true }); cookie = (await call('login', { username: 'hr1', password: 'secret-123' })).h.get('set-cookie').split(';')[0];
  assert.equal((await call('admin/user', { username: 'boss', name: 'B', password: 'secret-123', grp: gid('Manager'), active: true })).s, 403);
  assert.equal((await call('admin/group', { id: hr.id, name: 'HR', perms: ['settings.edit', 'users.edit'] })).s, 403);
  cookie = owner; await call('admin/user', { id: uid, username: 'mina', name: 'Mina', grp: gid('Order staff'), active: false }); cookie = mina; assert.equal((await call('admin/data')).s, 401); cookie = owner;
});
test('categories, photos, districts and dashboard', async () => {
  assert.equal((await call('admin/category', { name: 'Baby care', sort: 9, menu: true })).s, 200); assert.equal((await call('admin/category', { name: 'baby CARE', sort: 9 })).s, 400);
  const d = (await call('admin/data')).j, tea = d.products.find(p => p.id === 'tea'), c = d.categories.find(c => c.name === tea.cat);
  assert.equal((await call('admin/category', { id: c.id, remove: true })).s, 400); await call('admin/category', { ...c, name: 'Drinks' }); assert.equal((await call('catalog')).j.products.find(p => p.id === 'tea').cat, 'Drinks');
  assert.equal((await call('admin/photo', { data: Buffer.from('<svg onload=alert(1)>....').toString('base64') })).s, 400);
  const u = (await call('admin/photo', { data: fs.readFileSync(path.join(__dirname, '../public/favicon.png')).toString('base64') })).j.url; assert.equal((await fetch(`http://localhost:${server.address().port}${u}`)).headers.get('content-type'), 'image/png');
  const home = x => ord({ place: 'home', cart: { shop: { items: { tea: 5 } } }, idem: 'z' + x, district: x });
  assert.equal((await call('orders', { ...home('Sylhet'), expected: 1280 })).s, 400); await call('admin/settings', { districts: ['Dhaka', 'Sylhet', 'Nope'], homeFee: 60 }); assert.equal((await call('orders', { ...home('Sylhet'), expected: 1280 })).s, 200);
  const x = (await call('admin/dashboard?range=7d')).j; assert.equal(x.series.length, 7); assert.equal(x.districts.Sylhet.sales, 1280); assert.equal(x.now.sales, x.series.reduce((a, s) => a + s.sales, 0)); assert.equal((await call('admin/dashboard?range=12m')).j.series.length, 12);
});
test('customer registration, login and privacy', async () => {
  const admin = cookie, grab = r => r.h.get('set-cookie')?.split(';')[0] || ''; const tea = { shop: { items: { tea: 5 } } }, o = x => ord({ cart: tea, expected: 1150, phone: '01711111111', name: 'Rina', ...x });
  cookie = ''; assert.equal((await call('orders', o({ idem: 'g1' }))).s, 200); // guest order first
  assert.equal((await call('orders', o({ idem: 'r1', register: true, password: 'short' }))).s, 400); assert.equal((await call('me')).j.account, null);
  let r = await call('orders', o({ idem: 'r1', register: true, password: 'rina-pass-1' })); assert.equal(r.s, 200); assert.equal(r.j.registered, true); cookie = grab(r);
  let m = (await call('me')).j; assert.equal(m.account.name, 'Rina'); assert.equal(m.orders.length, 1, 'the earlier guest order stays private'); assert.ok(!JSON.stringify(m).includes('hash'));
  await call('orders', o({ idem: 'r2' })); assert.equal((await call('me')).j.orders.length, 2); const rina = cookie;
  cookie = ''; r = await call('orders', o({ idem: 'r3', register: true, password: 'someone-else' })); assert.equal(r.s, 409); assert.equal((await call('track', { code: 'x', phone: '01711111111' })).s, 404);
  assert.equal((await call('register', { name: 'X', phone: '01711111111', password: 'someone-else' })).s, 409); assert.equal((await call('signin', { phone: '01711111111', password: 'bad' })).s, 401);
  r = await call('register', { name: 'Omar', phone: '01722222222', password: 'omar-pass-1' }); cookie = grab(r); assert.equal((await call('me')).j.orders.length, 0); assert.equal((await call('admin/data')).s, 401);
  cookie = rina; assert.equal((await call('account', { old: 'nope', password: 'rina-pass-2' })).s, 400); r = await call('account', { old: 'rina-pass-1', password: 'rina-pass-2' }); assert.equal(r.s, 200); assert.equal((await call('me')).j.account, null); cookie = grab(r); assert.equal((await call('me')).j.account.name, 'Rina');
  const again = cookie; cookie = admin; const c = (await call('admin/data')).j.customers; assert.ok(c.find(x => x.phone === '01711111111').registered); assert.equal(c.find(x => x.phone === '01722222222').orders, 0);
  const t = (await call('admin/customer', { phone: '01711111111' })).j.password; cookie = again; assert.equal((await call('me')).j.account, null); assert.equal((await call('signin', { phone: '+8801711111111', password: t })).s, 200);
  cookie = admin;
});
test('several of the same bag', async () => {
  const items = Object.fromEntries(PRODUCTS.filter(p => p.monthly[1]).map(p => [p.id, p.monthly[1]])), live = (await call('catalog')).j;
  const q = n => quote({ monthly: { size: 1, n, items } }, live.products, live.settings, 'office'), one = q(1), three = q(3);
  assert.equal(three.total, one.total * 3); assert.equal(three.sections[0].lines[0].q, one.sections[0].lines[0].q * 3); for (const n of [0, 11, 1.5, -1, '2']) assert.ok(q(n).errors.length);
  const r = await call('orders', ord({ idem: 'bags', cart: { monthly: { size: 1, n: 3, items } }, expected: three.total })); assert.equal(r.s, 200); assert.equal(r.j.total, three.total);
  const t = (await call('track', { code: r.j.code, phone: ord({}).phone })).j; assert.equal(t.cart.monthly.n, 3); assert.equal(quote(t.cart, live.products, live.settings, 'office').total, three.total, 'ordering again gives the same bags');
});
test('remember me decides how long a login lasts', async () => {
  await call('register', { name: 'Remi', phone: '01733333333', password: 'remi-pass-1' }); const c = async remember => (await call('signin', { phone: '01733333333', password: 'remi-pass-1', remember })).h.get('set-cookie');
  assert.match(await c(true), /Max-Age=2592000/); const short = await c(false); assert.doesNotMatch(short, /Max-Age/);
  cookie = short.split(';')[0]; assert.equal((await call('me')).j.account.name, 'Remi'); assert.doesNotMatch((await call('account', { old: 'remi-pass-1', password: 'remi-pass-2' })).h.get('set-cookie'), /Max-Age/);
});
test('offers list', async () => {
  assert.equal((await call('subscribe', { phone: '123' })).s, 400); for (const p of ['01744444444', '+8801744444444']) assert.deepEqual((await call('subscribe', { phone: p })).j, { ok: true });
  assert.equal((await call('admin/unsubscribe', { phone: '01744444444' })).s, 401);
  const r = await call('login', { username: 'admin', password: 'test-pass' }); cookie = r.h.get('set-cookie').split(';')[0]; const list = async () => (await call('admin/data')).j.subscribers.map(x => x.phone);
  assert.deepEqual(await list(), ['01744444444']); assert.equal((await call('admin/unsubscribe', { phone: '01744444444' })).s, 200); assert.deepEqual(await list(), []);
  assert.equal((await call('admin/settings', { instagram: 'javascript:alert(1)' })).s, 400); assert.equal((await call('admin/settings', { instagram: 'https://www.instagram.com/x', youtube: '' })).s, 200); { const s = (await call('catalog')).j.settings; assert.equal(s.instagram, 'https://www.instagram.com/x'); assert.equal(s.youtube, ''); }
  assert.equal((await call('admin/settings', { hours: ' 9 AM - 9 PM ' })).s, 200); assert.equal((await call('catalog')).j.settings.hours, '9 AM - 9 PM');
});

test('daily prices save together and keep a history', async () => {
  cookie = (await call('login', { password: 'test-pass' })).h.get('set-cookie').split(';')[0];
  const get = async id => (await call('admin/data')).j.products.find(p => p.id === id), salt = await get('salt'), sugar = await get('sugar');
  assert.equal((await call('admin/prices', { items: [] })).s, 400);
  assert.equal((await call('admin/prices', { items: [{ id: 'salt', price: 50 }, { id: 'sugar', price: 0 }] })).s, 400); assert.equal((await get('salt')).price, salt.price, 'one bad price saves nothing');
  assert.equal((await call('admin/prices', { items: [{ id: 'salt', price: '45', cost: '40' }, { id: 'sugar', price: 120 }] })).s, 200);
  await call('admin/product', { ...await get('salt'), price: 47 }); // the Products page is recorded too
  const s = await get('salt'); assert.equal(s.price, 47); assert.equal(s.cost, 40); assert.equal(s.prev, salt.price); assert.ok(s.changed); assert.deepEqual(s.monthly, salt.monthly); assert.equal((await get('sugar')).cost, sugar.cost);
  assert.equal((await call('catalog')).j.products.find(p => p.id === 'salt').price, 47); assert.ok(!('prev' in (await call('catalog')).j.products[0]));
  const h = (await call('admin/pricelog?id=salt')).j.rows; assert.deepEqual(h.map(r => [r.was, r.price]), [[45, 47], [salt.price, 45]]);
  const gid = (await call('admin/data')).j.groups.find(g => g.name === 'Product staff').id; await call('admin/user', { name: 'Price Staff', username: 'pricer', password: 'pricer-pass', grp: gid, active: true });
  cookie = (await call('login', { username: 'pricer', password: 'pricer-pass' })).h.get('set-cookie').split(';')[0];
  assert.equal((await call('admin/prices', { items: [{ id: 'salt', price: 48, cost: 1 }] })).s, 200); assert.ok(!('cost' in (await call('admin/pricelog?id=salt')).j.rows[0]));
  cookie = ''; assert.equal((await call('admin/prices', { items: [{ id: 'salt', price: 9 }] })).s, 401); assert.equal((await call('admin/pricelog?id=salt')).s, 401);
  assert.equal(server.db.prepare("SELECT cost FROM products WHERE id='salt'").get().cost, 40, 'staff who cannot see buying prices cannot change them');
});

test('stock goes down with orders, comes back on cancel, and stops overselling', async () => {
  cookie = (await call('login', { password: 'test-pass' })).h.get('set-cookie').split(';')[0];
  const stock = async (id = 'tea') => (await call('admin/data')).j.products.find(p => p.id === id).stock, pub = async () => (await call('catalog')).j.products.find(p => p.id === 'tea'), set = b => call('admin/stock', { id: 'tea', ...b });
  const price = (await pub()).price, buy = (n, idem) => call('orders', ord({ idem, repeat: false, cart: { shop: { items: { tea: n } } }, expected: price * n }));
  assert.equal(await stock(), null); assert.equal((await buy(5, 's0')).s, 200); assert.equal(await stock(), null, 'not counted, so nothing changes');
  assert.equal((await set({ mode: 'in', q: '12' })).s, 200); assert.equal(await stock(), 12); assert.equal((await set({ mode: 'in', q: -3 })).s, 400); assert.equal((await set({ mode: 'out', q: 13 })).s, 400);
  const held = async () => (await call('admin/data')).j.buying.lines.find(l => l.id === 'tea').held, before = await held();
  const a = await buy(5, 's1'); assert.equal(a.s, 200); assert.equal(await stock(), 7); await buy(5, 's1'); assert.equal(await stock(), 7, 'a repeat click takes stock once'); assert.equal(await held() - before, 5);
  const no = await buy(8, 's2'); assert.equal(no.s, 400); assert.match(no.j.error, /Only 7/); assert.equal(await stock(), 7);
  assert.equal((await call('orders', ord({ idem: 's3', cart: { monthly: { size: 1, items: { ...items, tea: 4 } }, shop: { items: { tea: 4 } } } }))).s, 400, 'bags and single items count together');
  const o = (await call('admin/data')).j.orders.find(x => x.code === a.j.code), st = status => call('admin/order', { id: o.id, status });
  assert.equal((await call('admin/order', { id: o.id, reprice: true })).s, 200); assert.equal(await stock(), 7);
  await st('packed'); assert.equal(await stock(), 7); await st('cancelled'); await st('cancelled'); assert.equal(await stock(), 12); await st('new'); assert.equal(await stock(), 7);
  await st('cancelled'); await set({ mode: 'set', q: 3 }); assert.equal((await st('new')).s, 400); assert.equal((await call('admin/data')).j.orders.find(x => x.id === o.id).status, 'cancelled');
  await call('admin/product', { ...(await call('admin/data')).j.products.find(p => p.id === 'tea'), stock: 999 }); assert.equal(await stock(), 3, 'saving the product keeps its stock');
  await set({ mode: 'set', q: 0 }); assert.equal((await pub()).stock, 0); assert.match((await buy(5, 's4')).j.error, /out of stock/); await set({ mode: 'set', q: 5000 }); const p = await pub(); assert.equal(p.stock, null, 'a large stock is not shown to the public'); assert.ok(!('low' in p));
  assert.deepEqual((await call('admin/stocklog?id=tea')).j.rows.slice(-3).map(r => [r.why, r.delta, r.left]), [['Order cancelled', 5, 12], ['Order', -5, 7], ['Stock in', 12, 12]]);
  await set({ mode: 'off' }); assert.equal(await stock(), null); cookie = ''; assert.equal((await set({ mode: 'in', q: 1 })).s, 401); assert.equal((await call('admin/stocklog?id=tea')).s, 401);
});
