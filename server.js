// Citizen Bazar server. Needs Node 22.13 or newer. No npm packages.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { PRODUCTS, SETTINGS, CATS, quote, phone } = require('./public/shared.js'), BD = require('./public/bdmap.js');
const DISTRICTS = BD.d.map(d => d[0]);

const PORT = process.env.PORT || 3000, DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
let PASS = process.env.ADMIN_PASSWORD;
if (!PASS) { PASS = crypto.randomBytes(9).toString('base64url'); console.log(`ADMIN_PASSWORD is not set. Username: admin. Password for this run: ${PASS}`); }
fs.mkdirSync(DATA, { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'bazar.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL COLLATE NOCASE, sort INTEGER NOT NULL, menu INTEGER NOT NULL, nodisc INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS groups(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL COLLATE NOCASE, perms TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT NOT NULL, hash TEXT NOT NULL, grp INTEGER NOT NULL REFERENCES groups(id), active INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, phone TEXT UNIQUE NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL, place TEXT, district TEXT, address TEXT);
CREATE TABLE IF NOT EXISTS signins(token TEXT PRIMARY KEY, acct INTEGER NOT NULL REFERENCES accounts(id), until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS subscribers(phone TEXT PRIMARY KEY, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, who TEXT NOT NULL, what TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY, data TEXT NOT NULL, cost REAL);
CREATE TABLE IF NOT EXISTS prices(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, who TEXT NOT NULL, pid TEXT NOT NULL, was REAL NOT NULL, price REAL NOT NULL, wascost REAL, cost REAL);
CREATE INDEX IF NOT EXISTS bypid ON prices(pid,at);
CREATE TABLE IF NOT EXISTS stocklog(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, who TEXT NOT NULL, pid TEXT NOT NULL, delta REAL NOT NULL, left REAL, why TEXT NOT NULL, note TEXT, code TEXT);
CREATE INDEX IF NOT EXISTS stockpid ON stocklog(pid); CREATE INDEX IF NOT EXISTS stockcode ON stocklog(code);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, idem TEXT UNIQUE, created INTEGER NOT NULL, status TEXT NOT NULL,
 name TEXT NOT NULL, phone TEXT NOT NULL, place TEXT NOT NULL, address TEXT NOT NULL, slot TEXT, pay TEXT, note TEXT,
 kind TEXT NOT NULL, cart TEXT NOT NULL, bill TEXT NOT NULL, total INTEGER NOT NULL, remind INTEGER);
CREATE INDEX IF NOT EXISTS byphone ON orders(phone);`);
for (const c of ['stock', 'low']) if (!db.prepare('PRAGMA table_info(products)').all().some(x => x.name === c)) db.exec(`ALTER TABLE products ADD COLUMN ${c} REAL`); // stock NULL = not counted, low = warn at this amount
// Adds starting products the database does not have yet. Never overwrites one edited in the admin panel.
for (const p of PRODUCTS) db.prepare('INSERT OR IGNORE INTO products(id,data) VALUES(?,?)').run(p.id, JSON.stringify(p));

if (!db.prepare('PRAGMA table_info(orders)').all().some(c => c.name === 'district')) db.exec("ALTER TABLE orders ADD COLUMN district TEXT NOT NULL DEFAULT 'Dhaka'");
if (!db.prepare('PRAGMA table_info(orders)').all().some(c => c.name === 'acct')) db.exec('ALTER TABLE orders ADD COLUMN acct INTEGER'); // the signed-in customer who placed it
if (!db.prepare('SELECT count(*) n FROM categories').get().n) CATS.forEach((c, i) => db.prepare('INSERT INTO categories(name,sort,menu,nodisc) VALUES(?,?,?,?)').run(c, i + 1, c === 'Home & care' ? 0 : 1, i === 6 ? 1 : 0));

// ---- who may do what ----
const PERMS = {
  'dashboard.view': 'See the dashboard', 'orders.view': 'See orders', 'orders.edit': 'Change order status, prices and reminders', 'customers.view': 'See customers', 'customers.edit': 'Reset customer passwords, edit the offers list', 'buying.view': 'See the buying list',
  'products.view': 'See products', 'products.edit': 'Add and change products', 'categories.edit': 'Add and change categories', 'costs.view': 'See buying prices and profit', 'settings.edit': 'Change shop settings', 'users.edit': 'Manage users and groups'
};
const NEEDS = { 'customers.edit': 'customers.view', 'orders.edit': 'orders.view', 'products.edit': 'products.view', 'categories.edit': 'products.view' };
if (!db.prepare('SELECT count(*) n FROM groups').get().n) for (const [n, p] of [['Manager', Object.keys(PERMS).filter(p => p !== 'users.edit')], ['Order staff', ['orders.view', 'orders.edit', 'customers.view', 'buying.view']], ['Product staff', ['products.view', 'products.edit', 'categories.edit']], ['Viewer', ['dashboard.view', 'orders.view', 'products.view']]]) db.prepare('INSERT INTO groups(name,perms) VALUES(?,?)').run(n, JSON.stringify(p));
const hashPw = p => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + crypto.scryptSync(p, s, 32).toString('hex'); };
const checkPw = (p, h) => { const [s, k] = h.split(':'); return crypto.timingSafeEqual(crypto.scryptSync(String(p), Buffer.from(s, 'hex'), 32), Buffer.from(k, 'hex')); };
const DUMMY = hashPw('x');
const OWNER = { id: 0, username: 'admin', name: 'Owner', group: 'Owner', owner: true, perms: Object.keys(PERMS) }; // always signs in with ADMIN_PASSWORD
const log = (u, what) => db.prepare('INSERT INTO activity(at,who,what) VALUES(?,?,?)').run(Date.now(), u.name, what);

const UPLOADS = path.join(DATA, 'uploads'); fs.mkdirSync(UPLOADS, { recursive: true });
function tx(fn) { db.exec('BEGIN'); try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } }
const DAY = 864e5, STATUS = ['new', 'confirmed', 'packed', 'on the way', 'delivered', 'cancelled'];
const cats = () => db.prepare('SELECT * FROM categories ORDER BY sort,id').all().map(c => ({ ...c, menu: !!c.menu, nodisc: !!c.nodisc }));
const products = () => { const nd = new Map(cats().map(c => [c.name, c.nodisc])); return db.prepare('SELECT data,cost,stock,low FROM products').all().map(r => { const p = JSON.parse(r.data); return { ...p, nodisc: !!nd.get(p.cat), cost: r.cost, stock: r.stock, low: r.low }; }).sort((a, b) => a.sort - b.sort); };
// ---- stock ----
const r2 = n => +n.toFixed(2);
function moveStock(who, p, left, why, note = '', code = null) { db.prepare('UPDATE products SET stock=? WHERE id=?').run(left, p.id); db.prepare('INSERT INTO stocklog(at,who,pid,delta,left,why,note,code) VALUES(?,?,?,?,?,?,?,?)').run(Date.now(), who, p.id, r2((left ?? 0) - (p.stock ?? 0)), left, why, note, code); }
const heldBy = code => new Map(db.prepare('SELECT pid,-sum(delta) q FROM stocklog WHERE code=? GROUP BY pid').all(code).map(r => [r.pid, r2(r.q)])); // what an order has taken from stock
// Makes an order hold exactly these lines: all of them when placed or reopened, none when cancelled. Products that are not counted are left alone.
function holdStock(who, code, lines, why) {
  const want = {}, held = heldBy(code), by = new Map(products().map(p => [p.id, p])); for (const l of lines) want[l.id] = (want[l.id] || 0) + l.q;
  for (const id of new Set([...Object.keys(want), ...held.keys()])) {
    const p = by.get(id), diff = r2((want[id] || 0) - (held.get(id) || 0)); if (!p || p.stock == null || !diff) continue;
    const left = r2(p.stock - diff); if (diff > 0 && left < 0) throw new Bad(400, `Not enough stock of ${p.name}. Only ${p.stock} ${p.unit} left.`); moveStock(who, p, left, why, '', code);
  }
}
// Price history: one row each time a selling or buying price really changes, from any page.
const priced = (u, pid, old, price, cost) => { if (old.price !== price || (old.cost ?? null) !== cost) db.prepare('INSERT INTO prices(at,who,pid,was,price,wascost,cost) VALUES(?,?,?,?,?,?,?)').run(Date.now(), u.name, pid, old.price, price, old.cost ?? null, cost); };
function withYesterday(list) { // prev = the selling price when today (Dhaka) began, changed = when the selling price last changed
  const prev = new Map(db.prepare('SELECT pid,was,min(id) FROM prices WHERE at>=? GROUP BY pid').all(Date.parse(dkey(Date.now()) + 'T00:00:00Z') - DH).map(r => [r.pid, r.was])), last = new Map(db.prepare('SELECT pid,max(at) at FROM prices WHERE was<>price GROUP BY pid').all().map(r => [r.pid, r.at]));
  return list.map(p => ({ ...p, prev: prev.get(p.id) ?? p.price, changed: last.get(p.id) || null }));
}
const publicProducts = () => products().map(({ cost, ...p }) => p);
const settings = () => ({ ...SETTINGS, ...Object.fromEntries(db.prepare('SELECT k,v FROM settings').all().map(r => [r.k, JSON.parse(r.v)])) });
const order = r => r && { ...r, idem: undefined, cart: JSON.parse(r.cart), bill: JSON.parse(r.bill) };
class Bad extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }
const str = (v, max, label) => { v = typeof v === 'string' ? v.trim().slice(0, max) : ''; if (label && !v) throw new Bad(400, `${label} is required.`); return v; };
const num = (v, label, min = 0, max = 1e6) => { v = Number(v); if (!Number.isFinite(v) || v < min || v > max) throw new Bad(400, `${label} is not a valid number.`); return v; };

// ---- limits and sessions (kept in memory; restarting the server signs the admin out) ----
const hits = new Map(), sessions = new Map();
setInterval(() => { const t = Date.now(); for (const [k, h] of hits) if (h.until < t) hits.delete(k); for (const [k, s] of sessions) if (s.until < t) sessions.delete(k); }, 6e5).unref();
function limit(req, name, max, ms, extra = '') {
  // One office shares one IP, so these limits are generous for customers.
  const ip = process.env.TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() : req.socket.remoteAddress;
  const k = name + extra + '|' + ip, t = Date.now(); let h = hits.get(k); if (!h || h.until < t) hits.set(k, h = { n: 0, until: t + ms });
  if (++h.n > max) throw new Bad(429, 'Too many tries. Please wait a few minutes.');
}
const sid = req => /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
function whoami(req) {
  const s = sessions.get(sid(req)); if (!s || s.until < Date.now()) return null; if (s.uid === 0) return OWNER;
  const u = db.prepare('SELECT u.id,u.username,u.name,u.grp,g.name "group",g.perms FROM users u JOIN groups g ON g.id=u.grp WHERE u.id=? AND u.active=1').get(s.uid); return u ? { ...u, perms: JSON.parse(u.perms) } : null;
}
// ---- customer accounts (sign-ins are kept in the database, so a restart does not sign customers out) ----
const cid = req => /(?:^|;\s*)cid=([\w-]+)/.exec(req.headers.cookie || '')?.[1], tokenOf = t => sha(t).toString('hex');
const customer = req => { const t = cid(req); return t ? db.prepare('SELECT a.* FROM signins s JOIN accounts a ON a.id=s.acct WHERE s.token=? AND s.until>?').get(tokenOf(t), Date.now()) || null : null; };
function welcome(res, acct, keep = true) { // keep = "Remember me": 30 days, otherwise until the browser closes, one day at most
  const t = crypto.randomBytes(24).toString('base64url'); db.prepare('DELETE FROM signins WHERE until<?').run(Date.now()); db.prepare('INSERT INTO signins(token,acct,until) VALUES(?,?,?)').run(tokenOf(t), acct, Date.now() + (keep ? 30 : 1) * DAY);
  res.setHeader('Set-Cookie', `cid=${t}; HttpOnly; SameSite=Strict; Path=/${keep ? '; Max-Age=2592000' : ''}${process.env.TRUST_PROXY ? '; Secure' : ''}`);
}
function newAccount(name, ph, password) {
  if (db.prepare('SELECT 1 FROM accounts WHERE phone=?').get(ph)) throw new Bad(409, 'This mobile number already has an account. Please log in.');
  return Number(db.prepare('INSERT INTO accounts(phone,name,hash,created) VALUES(?,?,?,?)').run(ph, name, hashPw(pw(password)), Date.now()).lastInsertRowid);
}
// Only orders placed while signed in are shown. A phone number alone proves nothing, because it is not checked by SMS.
const mine = a => ({ account: { name: a.name, phone: a.phone, place: a.place, district: a.district, address: a.address }, orders: db.prepare('SELECT * FROM orders WHERE acct=? ORDER BY id DESC LIMIT 50').all(a.id).map(order).map(o => ({ ...shown(o), name: o.name, phone: o.phone, place: o.place, district: o.district, address: o.address, pay: o.pay, note: o.note })) }); // only the account's own orders carry these details, for the invoice
const shown = o => ({ code: o.code, created: o.created, status: o.status, slot: o.slot, bill: o.bill, cart: o.cart, total: o.total });
const signOut = uid => { for (const [k, s] of sessions) if (s.uid === uid) sessions.delete(k); };
const pw = v => { if (typeof v !== 'string' || v.length < 8 || v.length > 200) throw new Bad(400, 'The password needs at least 8 characters.'); return v; };
// Nobody can hand out, or take over, rights they do not have themselves.
const within = (me, perms) => { if (!me.owner && perms.some(p => !me.perms.includes(p))) throw new Bad(403, 'You cannot manage rights that you do not have yourself.'); };
const group = id => { const g = db.prepare('SELECT * FROM groups WHERE id=?').get(num(id, 'Group')); if (!g) throw new Bad(404, 'Group not found.'); return { ...g, perms: JSON.parse(g.perms) }; };
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const newCode = () => 'CB-' + Array.from({ length: 6 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[crypto.randomInt(31)]).join('');

const routes = {
  'GET /api/catalog': () => ({ products: publicProducts().map(({ low, stock, ...p }) => ({ ...p, stock: stock == null || stock > p.step * 50 ? null : stock })), settings: settings(), categories: cats().map(({ name, menu }) => ({ name, menu })) }),
  'POST /api/orders': (req, b, res) => {
    limit(req, 'order', 100, 36e5);
    const idem = str(b.idem, 60, 'Order key'), old = db.prepare('SELECT code,total FROM orders WHERE idem=?').get(idem); if (old) return old;
    const name = str(b.name, 80, 'Name'), ph = phone(b.phone), place = b.place === 'home' ? 'home' : 'office', address = str(b.address, 300, 'Delivery address');
    if (!ph) throw new Bad(400, 'Enter an 11-digit Bangladeshi mobile number.');
    const st = settings(), district = place === 'home' ? b.district || 'Dhaka' : 'Dhaka'; if (place === 'home' && !st.districts.includes(district)) throw new Bad(400, 'We do not deliver to that district yet.');
    const q = quote(b.cart, publicProducts(), st, place, district); if (q.errors.length) throw new Bad(400, q.errors[0]);
    if (b.expected !== q.total) throw new Bad(409, `Prices were updated. The new total is ৳${q.total}. Please check and order again.`);
    const kind = q.sections[0].key, now = Date.now(), code = newCode();
    const cart = Object.fromEntries(q.sections.map(s => [s.key, { size: s.size ?? undefined, n: s.n > 1 ? s.n : undefined, items: Object.fromEntries(s.lines.map(l => [l.id, l.each])) }]));
    const remind = b.repeat && kind !== 'shop' ? now + (kind === 'monthly' ? 25 : 5) * DAY : null;
    const me = customer(req); let acct = me?.id ?? null, fresh = false;
    tx(() => { // the new account and its first order are saved together, or not at all
    if (!me && b.register) { acct = newAccount(name, ph, b.password); fresh = true; }
    if (acct) db.prepare('UPDATE accounts SET place=?,district=?,address=? WHERE id=?').run(place, district, address, acct);
    db.prepare('UPDATE orders SET remind=NULL WHERE phone=? AND kind=?').run(ph, kind);
    db.prepare('INSERT INTO orders(code,idem,created,status,name,phone,place,address,slot,pay,note,kind,cart,bill,total,remind,district,acct) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(code, idem, now, 'new', name, ph, place, address, str(b.slot, 120), str(b.pay, 40), str(b.note, 500), kind, JSON.stringify(cart), JSON.stringify(q), q.total, remind, district, acct);
    holdStock('Customer', code, lines(q), 'Order');
    });
    if (fresh) welcome(res, acct);
    return { code, total: q.total, registered: fresh };
  },
  'POST /api/track': (req, b) => {
    limit(req, 'track', 200, 6e5);
    const o = order(db.prepare('SELECT * FROM orders WHERE code=? AND phone=?').get(str(b.code, 20).toUpperCase(), phone(b.phone) || ''));
    if (!o) throw new Bad(404, 'No order matches that code and mobile number.');
    return shown(o);
  },
  'POST /api/subscribe': (req, b) => { // the answer is the same for a new and an old number, so it tells nobody who is on the list
    limit(req, 'subscribe', 40, 36e5); const ph = phone(b.phone); if (!ph) throw new Bad(400, 'Enter an 11-digit Bangladeshi mobile number.');
    db.prepare('INSERT OR IGNORE INTO subscribers(phone,created) VALUES(?,?)').run(ph, Date.now()); return { ok: true };
  },
  'GET /api/me': req => { const a = customer(req); return a ? mine(a) : { account: null, orders: [] }; },
  'POST /api/register': (req, b, res) => {
    limit(req, 'register', 100, 36e5); const name = str(b.name, 80, 'Name'), ph = phone(b.phone); if (!ph) throw new Bad(400, 'Enter an 11-digit Bangladeshi mobile number.');
    welcome(res, newAccount(name, ph, b.password)); return { ok: true };
  },
  'POST /api/signin': (req, b, res) => {
    const ph = phone(b.phone) || ''; limit(req, 'signin', 150, 9e5); limit(req, 'signin', 10, 9e5, ph);
    const a = db.prepare('SELECT id,hash FROM accounts WHERE phone=?').get(ph); if (!checkPw(b.password, a ? a.hash : DUMMY) || !a) throw new Bad(401, 'Wrong mobile number or password.');
    welcome(res, a.id, b.remember !== false); return { ok: true };
  },
  'POST /api/signout': (req, b, res) => { const t = cid(req); if (t) db.prepare('DELETE FROM signins WHERE token=?').run(tokenOf(t)); res.setHeader('Set-Cookie', 'cid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); return { ok: true }; },
  'POST /api/account': (req, b, res) => {
    const a = customer(req); if (!a) throw new Bad(401, 'Please log in again.');
    if (b.password) { limit(req, 'signin', 10, 9e5, a.phone); if (!checkPw(b.old, a.hash)) throw new Bad(400, 'The current password is wrong.'); const keep = db.prepare('SELECT until FROM signins WHERE token=?').get(tokenOf(cid(req))).until > Date.now() + DAY; db.prepare('UPDATE accounts SET hash=? WHERE id=?').run(hashPw(pw(b.password)), a.id); db.prepare('DELETE FROM signins WHERE acct=?').run(a.id); welcome(res, a.id, keep); }
    else db.prepare('UPDATE accounts SET name=? WHERE id=?').run(str(b.name, 80, 'Name'), a.id);
    return { ok: true };
  },
  'POST /api/login': (req, b, res) => {
    limit(req, 'login', 10, 9e5);
    const name = str(b.username, 40) || 'admin'; let uid = null;
    if (name.toLowerCase() === 'admin') { if (crypto.timingSafeEqual(sha(b.password), sha(PASS))) uid = 0; }
    else { const u = db.prepare('SELECT id,hash,active FROM users WHERE username=?').get(name); if (checkPw(b.password, u ? u.hash : DUMMY) && u?.active) uid = u.id; }
    if (uid === null) throw new Bad(401, 'Wrong username or password.');
    const id = crypto.randomBytes(24).toString('base64url'); sessions.set(id, { uid, until: Date.now() + 7 * DAY });
    res.setHeader('Set-Cookie', `sid=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${process.env.TRUST_PROXY ? '; Secure' : ''}`); return { ok: true };
  },
  'POST /api/admin/logout': req => { sessions.delete(sid(req)); return { ok: true }; },
  'POST /api/admin/password': (req, b) => {
    limit(req, 'login', 10, 9e5); const me = req.user; if (me.owner) throw new Bad(400, 'The owner password is set with ADMIN_PASSWORD when the server starts.');
    if (!checkPw(b.old, db.prepare('SELECT hash FROM users WHERE id=?').get(me.id).hash)) throw new Bad(400, 'The current password is wrong.');
    db.prepare('UPDATE users SET hash=? WHERE id=?').run(hashPw(pw(b.password)), me.id); const keep = sid(req), s = sessions.get(keep); signOut(me.id); sessions.set(keep, s); return { ok: true };
  },
  // Each part is sent only to people whose group allows it.
  'GET /api/admin/data': (req) => {
    const me = req.user, can = p => me.perms.includes(p), out = { me: { ...me, hash: undefined }, demo: !!process.env.DEMO, now: Date.now(), statuses: STATUS, permissions: PERMS, categories: cats(), newOrders: 0 };
    const rows = can('orders.view') || can('customers.view') || can('buying.view') ? db.prepare('SELECT * FROM orders ORDER BY id DESC').all() : [];
    if (can('orders.view')) { out.orders = rows.slice(0, 2000).map(order); out.newOrders = rows.filter(o => o.status === 'new').length; }
    if (can('customers.view')) { out.customers = customers(rows); out.subscribers = db.prepare('SELECT * FROM subscribers ORDER BY created DESC').all(); }
    if (can('buying.view')) out.buying = buying(rows, can('costs.view'));
    if (can('products.view')) out.products = withYesterday(can('costs.view') ? products() : publicProducts());
    if (can('settings.edit')) out.settings = settings();
    if (can('users.edit')) { out.groups = db.prepare('SELECT * FROM groups ORDER BY id').all().map(g => ({ ...g, perms: JSON.parse(g.perms) })); out.users = db.prepare('SELECT id,username,name,grp,active FROM users ORDER BY name').all(); }
    return out;
  },
  'GET /api/admin/dashboard': (req, b, res, query) => dashboard(query.get('range'), req.user.perms.includes('costs.view')),
  'POST /api/admin/order': (req, b) => {
    const o = order(db.prepare('SELECT * FROM orders WHERE id=?').get(num(b.id, 'Order'))); if (!o) throw new Bad(404, 'Order not found.');
    if (b.status) { if (!STATUS.includes(b.status)) throw new Bad(400, 'Unknown status.'); tx(() => {
      const off = b.status === 'cancelled'; if (off !== (o.status === 'cancelled')) holdStock(req.user.name, o.code, off ? [] : lines(o.bill), off ? 'Order cancelled' : 'Order reopened');
      log(req.user, `set order ${o.code} to ${b.status}`); db.prepare('UPDATE orders SET status=? WHERE id=?').run(b.status, o.id); if (off) db.prepare('UPDATE orders SET remind=NULL WHERE id=?').run(o.id); }); }
    if (b.reminder === 'skip') db.prepare('UPDATE orders SET remind=? WHERE id=?').run(Date.now() + (o.kind === 'monthly' ? 30 : 7) * DAY, o.id);
    if (b.reminder === 'stop') db.prepare('UPDATE orders SET remind=NULL WHERE id=?').run(o.id);
    if (b.reprice) {
      if (o.status !== 'new') throw new Bad(400, 'Only new orders can be repriced.');
      const q = quote(o.cart, publicProducts().map(p => ({ ...p, active: true, stock: null })), settings(), o.place, o.district); // items already ordered stay on the order
      const gone = q.errors.find(e => e.startsWith('A product')); if (gone) throw new Bad(400, gone);
      db.prepare('UPDATE orders SET bill=?,total=? WHERE id=?').run(JSON.stringify(q), q.total, o.id); log(req.user, `updated prices of order ${o.code}`);
    }
    return { ok: true };
  },
  'POST /api/admin/product': (req, b) => {
    const now = products(), old = now.find(p => p.id === b.id), three = v => { if (!Array.isArray(v) || v.length !== 3) throw new Bad(400, 'Give three bag quantities.'); return v.map(x => num(x, 'Package quantity', 0, 1000)); };
    const p = { ...(old || { id: 'p' + crypto.randomBytes(4).toString('hex'), sort: Math.max(0, ...now.map(p => p.sort)) + 1, art: 'pack', color: '#c8201f' }) }; for (const k of ['cost', 'nodisc', 'stock', 'low']) delete p[k];
    p.name = str(b.name, 80, 'Product name'); p.bn = str(b.bn, 80); p.kw = str(b.kw, 120); p.unit = str(b.unit, 20, 'Unit');
    if (!cats().some(c => c.name === b.cat)) throw new Bad(400, 'Choose a category.'); p.cat = b.cat;
    p.price = num(b.price, 'Price', 1); p.step = num(b.step, 'Step', .1, 100); p.monthly = three(b.monthly); p.weekly = three(b.weekly); p.active = !!b.active;
    if ([...p.monthly, ...p.weekly].some(q => Math.abs(q / p.step - Math.round(q / p.step)) > 1e-9)) throw new Bad(400, 'Bag quantities must be multiples of the step.');
    p.img = str(b.img, 500); if (p.img && !/^(https:\/\/|\/uploads\/[a-f0-9]+\.(jpg|png|webp)$)/.test(p.img)) throw new Bad(400, 'Upload a photo, or use a link that starts with https://');
    const cost = !req.user.perms.includes('costs.view') ? old?.cost ?? null : b.cost === '' || b.cost == null ? null : num(b.cost, 'Buying price');
    db.prepare('INSERT INTO products(id,data,cost) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,cost=excluded.cost').run(p.id, JSON.stringify(p), cost); if (old) priced(req.user, p.id, old, p.price, cost); log(req.user, `${old ? 'changed' : 'added'} product ${p.name}`); return { id: p.id };
  },
  // Daily prices: all changes are saved together, or none of them.
  'POST /api/admin/prices': (req, b) => {
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 1000) throw new Bad(400, 'Change at least one price first.');
    const now = new Map(products().map(p => [p.id, p])), seeCost = req.user.perms.includes('costs.view');
    tx(() => { for (const i of b.items) {
      const old = now.get(i?.id); if (!old) throw new Bad(404, 'A product was not found. Reload the page.');
      const price = 'price' in i ? num(i.price, `Selling price of ${old.name}`, 1) : old.price, cost = !seeCost || !('cost' in i) ? old.cost ?? null : i.cost === '' || i.cost == null ? null : num(i.cost, `Buying price of ${old.name}`);
      const { cost: _, nodisc, stock, low, ...p } = old; db.prepare('UPDATE products SET data=?,cost=? WHERE id=?').run(JSON.stringify({ ...p, price }), cost, p.id); priced(req.user, p.id, old, price, cost); now.set(p.id, { ...old, price, cost });
    } log(req.user, `updated prices of ${b.items.length} product${b.items.length > 1 ? 's' : ''}`); });
    return { ok: true };
  },
  'GET /api/admin/pricelog': (req, b, res, query) => {
    const seeCost = req.user.perms.includes('costs.view');
    return { rows: db.prepare(`SELECT at,who,was,price${seeCost ? ',wascost,cost' : ''} FROM prices WHERE pid=? ${seeCost ? '' : 'AND was<>price '}ORDER BY id DESC LIMIT 60`).all(String(query.get('id'))) };
  },
  'POST /api/admin/stock': (req, b) => {
    const p = products().find(p => p.id === b.id); if (!p) throw new Bad(404, 'A product was not found. Reload the page.');
    const q = () => { const v = r2(num(b.q, 'Quantity', b.mode === 'set' ? 0 : .01)); return v; }, note = str(b.note, 120), who = req.user.name, was = p.stock ?? 0, say = t => log(req.user, `${t} ${p.name}`);
    tx(() => {
      if (b.mode === 'in') { const n = q(); moveStock(who, p, r2(was + n), 'Stock in', note); say(`added ${n} ${p.unit} to stock:`); }
      else if (b.mode === 'out') { const n = q(); if (n > was) throw new Bad(400, `Only ${was} ${p.unit} of ${p.name} in stock.`); moveStock(who, p, r2(was - n), 'Taken out', note); say(`took ${n} ${p.unit} out of stock:`); }
      else if (b.mode === 'set') { const n = q(); moveStock(who, p, n, 'Counted', note); say(`counted ${n} ${p.unit} in stock:`); }
      else if (b.mode === 'off') { if (p.stock != null) moveStock(who, p, null, 'Stopped counting', note); say('stopped counting stock of'); }
      else if (b.mode === 'low') db.prepare('UPDATE products SET low=? WHERE id=?').run(b.q === '' || b.q == null ? null : num(b.q, 'Warning level'), p.id);
      else throw new Bad(400, 'Choose what to do with the stock.');
    });
    return { ok: true };
  },
  'GET /api/admin/stocklog': (req, b, res, query) => ({ rows: db.prepare('SELECT at,who,delta,left,why,note,code FROM stocklog WHERE pid=? ORDER BY id DESC LIMIT 60').all(String(query.get('id'))) }),
  'POST /api/admin/customer': (req, b) => {
    const a = db.prepare('SELECT * FROM accounts WHERE phone=?').get(phone(b.phone) || ''); if (!a) throw new Bad(404, 'This customer has no account.');
    const temp = Array.from({ length: 10 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[crypto.randomInt(31)]).join(''); db.prepare('UPDATE accounts SET hash=? WHERE id=?').run(hashPw(temp), a.id); db.prepare('DELETE FROM signins WHERE acct=?').run(a.id);
    log(req.user, `reset the password of customer ${a.name}`); return { password: temp };
  },
  'POST /api/admin/unsubscribe': (req, b) => { const ph = phone(b.phone) || ''; if (!db.prepare('DELETE FROM subscribers WHERE phone=?').run(ph).changes) throw new Bad(404, 'This number is not on the list.'); log(req.user, 'removed a number from the offers list'); return { ok: true }; },
  'POST /api/admin/photo': (req, b) => {
    const d = Buffer.from(typeof b.data === 'string' ? b.data : '', 'base64'), ext = d.length < 12 ? null : d.readUInt16BE(0) === 0xffd8 ? 'jpg' : d.readUInt32BE(0) === 0x89504e47 ? 'png' : d.toString('latin1', 0, 4) === 'RIFF' && d.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : null;
    if (!ext) throw new Bad(400, 'Use a JPG, PNG or WebP photo.');
    const f = crypto.createHash('sha256').update(d).digest('hex').slice(0, 32) + '.' + ext; fs.writeFileSync(path.join(UPLOADS, f), d); return { url: '/uploads/' + f };
  },
  'POST /api/admin/category': (req, b) => {
    const old = b.id ? db.prepare('SELECT * FROM categories WHERE id=?').get(num(b.id, 'Category')) : null; if (b.id && !old) throw new Bad(404, 'Category not found.');
    const used = old ? products().filter(p => p.cat === old.name) : [];
    if (b.remove) { if (used.length) throw new Bad(400, `Move its ${used.length} products to another category first.`); db.prepare('DELETE FROM categories WHERE id=?').run(old.id); log(req.user, `deleted category ${old.name}`); return { ok: true }; }
    const name = str(b.name, 50, 'Category name'), sort = num(b.sort, 'Position', 0, 999); if (db.prepare('SELECT 1 FROM categories WHERE name=? AND id<>?').get(name, old?.id || 0)) throw new Bad(400, 'A category with that name exists.');
    tx(() => {
      if (old) { db.prepare('UPDATE categories SET name=?,sort=?,menu=?,nodisc=? WHERE id=?').run(name, sort, +!!b.menu, +!!b.nodisc, old.id); if (name !== old.name) for (const { cost, nodisc, stock, low, ...p } of used) db.prepare('UPDATE products SET data=? WHERE id=?').run(JSON.stringify({ ...p, cat: name }), p.id); }
      else db.prepare('INSERT INTO categories(name,sort,menu,nodisc) VALUES(?,?,?,?)').run(name, sort, +!!b.menu, +!!b.nodisc);
    });
    log(req.user, `${old ? 'changed' : 'created'} category ${name}`); return { ok: true };
  },
  'POST /api/admin/group': (req, b) => {
    const old = b.id ? group(b.id) : null; if (old) within(req.user, old.perms);
    if (b.remove) { if (db.prepare('SELECT 1 FROM users WHERE grp=?').get(old.id)) throw new Bad(400, 'Move its users to another group first.'); db.prepare('DELETE FROM groups WHERE id=?').run(old.id); log(req.user, `deleted group ${old.name}`); return { ok: true }; }
    const name = str(b.name, 50, 'Group name'); if (name.toLowerCase() === 'owner' || db.prepare('SELECT 1 FROM groups WHERE name=? AND id<>?').get(name, old?.id || 0)) throw new Bad(400, 'That group name is taken.');
    const want = new Set((Array.isArray(b.perms) ? b.perms : []).filter(p => Object.hasOwn(PERMS, p))); for (const p of [...want]) if (NEEDS[p]) want.add(NEEDS[p]);
    if (!want.size) throw new Bad(400, 'Tick at least one permission.'); within(req.user, [...want]); const perms = JSON.stringify(Object.keys(PERMS).filter(p => want.has(p)));
    if (old) db.prepare('UPDATE groups SET name=?,perms=? WHERE id=?').run(name, perms, old.id); else db.prepare('INSERT INTO groups(name,perms) VALUES(?,?)').run(name, perms);
    log(req.user, `${old ? 'changed' : 'created'} group ${name}`); return { ok: true };
  },
  'POST /api/admin/user': (req, b) => {
    const me = req.user, old = b.id ? db.prepare('SELECT * FROM users WHERE id=?').get(num(b.id, 'User')) : null; if (b.id && !old) throw new Bad(404, 'User not found.');
    if (old) within(me, group(old.grp).perms); const g = group(b.grp); within(me, g.perms);
    const username = str(b.username, 40, 'Username'), name = str(b.name, 80, 'Name'), active = +!!b.active;
    if (!/^[\w.@-]{3,40}$/.test(username) || username.toLowerCase() === 'admin' || db.prepare('SELECT 1 FROM users WHERE username=? AND id<>?').get(username, old?.id || 0)) throw new Bad(400, 'That username is taken or has characters we cannot use.');
    if (old && old.id === me.id && (!active || g.id !== old.grp)) throw new Bad(400, 'You cannot deactivate yourself or change your own group.');
    if (old) { db.prepare('UPDATE users SET username=?,name=?,grp=?,active=?,hash=? WHERE id=?').run(username, name, g.id, active, b.password ? hashPw(pw(b.password)) : old.hash, old.id); if (b.password || !active) signOut(old.id); }
    else db.prepare('INSERT INTO users(username,name,grp,active,hash) VALUES(?,?,?,?,?)').run(username, name, g.id, active, hashPw(pw(b.password)));
    log(me, `${old ? 'changed' : 'added'} user ${name}`); return { ok: true };
  },
  'POST /api/admin/settings': (req, b) => {
    const clean = {};
    for (const k in SETTINGS) if (k in b) {
      if (k === 'whatsapp') { if (!/^\d{10,15}$/.test(b[k])) throw new Bad(400, 'WhatsApp number: digits only, with country code.'); clean[k] = b[k]; }
      else if (k === 'facebook') { if (!/^https:\/\//.test(b[k])) throw new Bad(400, 'The Facebook link must start with https://'); clean[k] = str(b[k], 200); }
      else if (k === 'instagram' || k === 'youtube') { const v = typeof b[k] === 'string' ? b[k].trim() : ''; if (v && !/^https:\/\//.test(v)) throw new Bad(400, `The ${k === 'youtube' ? 'YouTube' : 'Instagram'} link must start with https://`); clean[k] = v && str(v, 200); } // empty hides the icon
      else if (k === 'hours') clean[k] = typeof b[k] === 'string' ? b[k].trim().slice(0, 60) : '';
      else if (k === 'districts') { const d = Array.isArray(b[k]) ? DISTRICTS.filter(x => b[k].includes(x)) : []; if (!d.length) throw new Bad(400, 'Choose at least one delivery district.'); clean[k] = d; }
      else clean[k] = num(b[k], k, 0, k.endsWith('Off') ? 90 : 1e6);
    }
    for (const k in clean) db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(clean[k])); log(req.user, 'changed shop settings'); return { ok: true };
  }
};
const NEED = { unsubscribe: 'customers.edit', customer: 'customers.edit', dashboard: 'dashboard.view', order: 'orders.edit', product: 'products.edit', prices: 'products.edit', pricelog: 'products.view', stock: 'products.edit', stocklog: 'products.view', photo: 'products.edit', category: 'categories.edit', settings: 'settings.edit', group: 'users.edit', user: 'users.edit' }; // data, logout and password need only a sign-in

// ---- figures for the admin panel ----
const lines = bill => bill.sections.flatMap(s => s.lines), DH = 6 * 36e5, dkey = t => new Date(t + DH).toISOString().slice(0, 10); // Dhaka calendar day
function customers(rows) {
  const m = new Map(); // newest order first, so the first one seen holds the latest details
  for (const o of rows) { let c = m.get(o.phone); if (!c) m.set(o.phone, c = { phone: o.phone, name: o.name, address: o.address, place: o.place, district: o.district, orders: 0, spent: 0, monthly: 0, last: o.created }); c.first = o.created; if (o.status !== 'cancelled') { c.orders++; c.spent += o.total; if (o.kind === 'monthly') c.monthly++; } }
  for (const a of db.prepare('SELECT * FROM accounts ORDER BY id DESC').all()) { let c = m.get(a.phone); if (!c) m.set(a.phone, c = { phone: a.phone, name: a.name, address: a.address || '', place: a.place || '', district: a.district || '', orders: 0, spent: 0, monthly: 0, first: a.created, last: null }); c.registered = a.created; }
  return [...m.values()];
}
function buying(rows, costs) {
  const t = {}, ps = products(), by = new Map(ps.map(p => [p.id, p])), open = rows.filter(o => ['new', 'confirmed'].includes(o.status));
  for (const o of open) { const held = heldBy(o.code); for (const l of lines(JSON.parse(o.bill))) { const e = (t[l.id] ??= { id: l.id, name: l.name, unit: l.unit, bn: by.get(l.id)?.bn, sort: by.get(l.id)?.sort ?? 0, cost: costs ? by.get(l.id)?.cost ?? null : undefined, q: 0, held: 0 }), h = Math.min(l.q, held.get(l.id) || 0); e.q = r2(e.q + l.q); e.held = r2(e.held + h); held.set(l.id, (held.get(l.id) || 0) - h); } } // held = already set aside from our own stock, so it need not be bought
  return { orders: open.length, lines: Object.values(t).sort((a, b) => a.sort - b.sort) };
}
function dashboard(range, costs) {
  const now = Date.now(), days = { '7d': 7, '30d': 30, '12m': 365 }[range] || 30, year = days === 365, today = dkey(now), buckets = [];
  if (year) for (let i = 11; i >= 0; i--) buckets.push(new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1 - i, 1)).toISOString().slice(0, 7)); else for (let i = days - 1; i >= 0; i--) buckets.push(dkey(now - i * DAY));
  const from = Date.parse(buckets[0] + (year ? '-01' : '') + 'T00:00:00Z') - DH, back = from - (now - from);
  const rows = db.prepare("SELECT created,phone,total,district,status,bill FROM orders WHERE created>=?").all(back), ok = rows.filter(o => o.status !== 'cancelled'), cur = ok.filter(o => o.created >= from), prev = ok.filter(o => o.created < from);
  const ps = new Map(products().map(p => [p.id, p])), sum = l => ({ sales: l.reduce((a, o) => a + o.total, 0), orders: l.length, customers: new Set(l.map(o => o.phone)).size });
  const series = Object.fromEntries(buckets.map(b => [b, { at: b, sales: 0, orders: 0 }])), districts = {}, top = {}, cat = {}; let profit = 0, known = cur.length > 0;
  for (const o of cur) {
    const s = series[dkey(o.created).slice(0, year ? 7 : 10)], bill = JSON.parse(o.bill), d = districts[o.district] ??= { sales: 0, orders: 0 }; if (s) { s.sales += o.total; s.orders++; } d.sales += o.total; d.orders++; profit -= bill.off;
    for (const l of lines(bill)) { const p = ps.get(l.id), c = p?.cat || 'Other', t = top[l.id] ??= { id: l.id, name: l.name, unit: l.unit, q: 0, sales: 0, orders: 0 }; t.q += l.q; t.sales += l.sum; t.orders++; cat[c] = (cat[c] || 0) + l.sum; if (p?.cost == null) known = false; else profit += l.sum - p.cost * l.q; }
  }
  const status = Object.fromEntries(STATUS.map(s => [s, rows.filter(o => o.created >= from && o.status === s).length]));
  return { range: year ? '12m' : days + 'd', now: sum(cur), before: sum(prev), series: Object.values(series), districts, top: Object.values(top).sort((a, b) => b.sales - a.sales).slice(0, 6), cats: Object.entries(cat).sort((a, b) => b[1] - a[1]), status, profit: costs ? (known ? Math.round(profit) : null) : undefined, activity: db.prepare('SELECT at,who,what FROM activity ORDER BY id DESC LIMIT 8').all() };
}
const FILES = { '/': 'index.html', '/admin': 'admin.html' }, TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', svg: 'image/svg+xml', webp: 'image/webp' };
for (const f of fs.readdirSync(path.join(__dirname, 'public'))) FILES['/' + f] = f;
const body = (req, max) => new Promise((ok, no) => { let n = 0; const c = []; req.on('data', d => { n += d.length; if (n > max) { no(new Bad(413, 'Request is too large.')); req.pause(); } else c.push(d); }).on('end', () => { try { const v = JSON.parse(Buffer.concat(c)); if (!v || typeof v !== 'object') throw 0; ok(v); } catch { no(new Bad(400, 'Invalid request.')); } }).on('error', no); });

const server = http.createServer(async (req, res) => {
  const [url, qs] = req.url.split('?');
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  try {
    if (url.startsWith('/api/')) {
      const fn = routes[`${req.method} ${url}`]; if (!fn) throw new Bad(404, 'Not found.');
      if (url.startsWith('/api/admin/')) { req.user = whoami(req); if (!req.user) throw new Bad(401, 'Please sign in.'); const need = NEED[url.slice(11)]; if (need && !req.user.perms.includes(need)) throw new Bad(403, 'Your group does not allow this.'); }
      let b; if (req.method === 'POST') { if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new Bad(415, 'Send JSON.'); b = await body(req, url === '/api/admin/photo' ? 4e6 : 1e5); }
      return send(200, fn(req, b, res, new URLSearchParams(qs)));
    }
    const up = /^\/uploads\/([a-f0-9]{32}\.(jpg|png|webp))$/.exec(url), pic = up && path.join(UPLOADS, up[1]);
    if (pic && fs.existsSync(pic)) { res.writeHead(200, { 'Content-Type': { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[up[2]], 'Cache-Control': 'public, max-age=31536000, immutable' }); return res.end(fs.readFileSync(pic)); }
    const f = Object.hasOwn(FILES, url) && FILES[url]; if (!f || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[f.split('.').pop()] + (/\.(png|webp)$/.test(f) ? '' : '; charset=utf-8'), 'Cache-Control': 'no-cache' }); res.end(fs.readFileSync(path.join(__dirname, 'public', f)));
  } catch (e) { if (!(e instanceof Bad)) console.error(e); send(e.code >= 400 ? e.code : 500, { error: e instanceof Bad ? e.message : 'Something went wrong. Please try again.' }); }
});
server.listen(PORT, process.env.HOST, () => console.log(`Citizen Bazar: http://localhost:${server.address().port}  Admin: /admin`));
module.exports = server; server.db = db; server.hashPw = hashPw;
