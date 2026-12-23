/* Invoice shown after an order and downloaded as a PDF. The PDF pages are drawn by the browser, so Bangla names and addresses print correctly. */
const Invoice = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), tk = n => '৳' + Math.round(n).toLocaleString('en-IN');
  const date = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const to = o => [o.place === 'home' ? 'Home delivery' : 'Office delivery', o.address + (o.place === 'home' && o.district ? `, ${o.district}` : '')];
  const totals = b => { const sub = b.sections.reduce((a, s) => a + s.sub, 0), off = b.sections.reduce((a, s) => a + s.off, 0); return [['Subtotal', tk(sub)], ...(off ? [['Bag saving', '-' + tk(off)]] : []), ['Delivery', b.ship ? tk(b.ship) : 'Free']]; };
  const note = 'We confirm the final price with you before delivery.';
  const phoneOf = C => C.whatsapp.replace(/^88/, '');

  const html = (o, C) => `<article class="inv" aria-label="Invoice ${esc(o.code)}"><div class="ih"><img src="logo.png" alt="Citizen Bazar" width="181" height="40"><div><h2>Invoice</h2><p>${esc(o.code)}<br>${date(o.created)}</p></div></div>
<div class="iw"><div><h3>Bill to</h3><p><b>${esc(o.name)}</b><br>${esc(o.phone)}</p></div><div><h3>Deliver to</h3><p>${to(o).map(esc).join('<br>')}</p></div><div><h3>Delivery time</h3><p>${esc(o.slot)}</p></div><div><h3>Payment</h3><p>${esc(o.pay)}</p></div></div>
<table><thead><tr><th>Item</th><th class="n">Quantity</th><th class="n">Price</th><th class="n">Amount</th></tr></thead>${o.bill.sections.map(s => `<tbody><tr class="is"><th colspan="4">${esc(s.title)}</th></tr>${s.lines.map(l => `<tr><td>${esc(l.name)}</td><td class="n">${l.q} ${esc(l.unit)}</td><td class="n">${tk(l.price)}</td><td class="n">${tk(l.sum)}</td></tr>`).join('')}</tbody>`).join('')}</table>
<dl>${totals(o.bill).map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}<div class="it"><dt>Total</dt><dd>${tk(o.total)}</dd></div></dl>${o.note ? `<p><b>Your note:</b> ${esc(o.note)}</p>` : ''}<p class="soft">${note} Questions? WhatsApp ${esc(phoneOf(C))}.</p></article>`;

  async function pages(o, C) {
    const W = 794, H = 1123, K = 2, L = 56, R = W - 56, out = []; let c, y; // A4 at 96 dpi, drawn at double size
    const font = (w, s) => `${w} ${s}px Inter,'Anek Bangla',sans-serif`, all = JSON.stringify(o) + '৳';
    await Promise.all([400, 600, 700].flatMap(w => [`${w} 16px Inter`, `${w} 16px 'Anek Bangla'`]).map(f => document.fonts.load(f, all).catch(() => {})));
    const logo = await new Promise(ok => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = 'logo.png'; });
    const text = (s, x, yy, w = 400, size = 13, color = '#14213b', align = 'left') => { c.font = font(w, size); c.fillStyle = color; c.textAlign = align; c.fillText(s, x, yy); };
    const wrap = (s, max, w = 400, size = 13) => { // long words are cut too
      c.font = font(w, size); const rows = [];
      for (const part of String(s).split('\n')) { let row = ''; for (let word of part.split(/\s+/)) { while (c.measureText(word).width > max) { let n = word.length - 1; while (n > 1 && c.measureText(word.slice(0, n)).width > max) n--; if (row) rows.push(row); rows.push(word.slice(0, n)); row = ''; word = word.slice(n); } const t = row ? row + ' ' + word : word; if (c.measureText(t).width > max) { rows.push(row); row = word; } else row = t; } rows.push(row); }
      return rows;
    };
    const rule = (yy, color = '#dfe4ec', h = 1) => { c.fillStyle = color; c.fillRect(L, yy, R - L, h); };
    const page = () => { const e = document.createElement('canvas'); e.width = W * K; e.height = H * K; c = e.getContext('2d'); c.scale(K, K); c.fillStyle = '#fff'; c.fillRect(0, 0, W, H); out.push(e); y = 56; };
    const head = () => { c.fillStyle = '#eef4e2'; c.fillRect(L, y, R - L, 30); text('Item', L + 10, y + 20, 600); text('Quantity', 480, y + 20, 600, 13, undefined, 'right'); text('Price', 590, y + 20, 600, 13, undefined, 'right'); text('Amount', R - 10, y + 20, 600, 13, undefined, 'right'); y += 30; };
    const room = (h, table) => { if (y + h > H - 80) { page(); text(`Invoice ${o.code}, continued`, L, y, 600); y += 18; if (table) head(); } };
    page();
    if (logo) c.drawImage(logo, L, y - 8, 199, 44); text('Invoice', R, y + 16, 700, 28, undefined, 'right'); text(o.code, R, y + 40, 600, 14, undefined, 'right'); text(date(o.created), R, y + 60, 400, 13, '#56627a', 'right');
    y += 84; rule(y, '#466510', 2); y += 30;
    const half = (R - L) / 2 - 16, block = (title, rows, x) => { text(title, x, y, 600, 12, '#466510'); let yy = y + 20; rows.forEach(([s, w]) => wrap(s, half, w).forEach(r => { text(r, x, yy, w); yy += 19; })); return yy; };
    y = Math.max(block('Bill to', [[o.name, 600], [o.phone, 400]], L), block('Deliver to', to(o).map((s, i) => [s, i ? 400 : 600]), L + half + 32)) + 14;
    y = Math.max(block('Delivery time', [[o.slot, 400]], L), block('Payment', [[o.pay, 400]], L + half + 32)) + 10;
    head();
    for (const s of o.bill.sections) {
      room(64, true); text(s.title, L + 10, y + 22, 700); y += 32;
      for (const l of s.lines) { const n = wrap(l.name, 320), h = n.length * 18 + 10; room(h, true); n.forEach((r, i) => text(r, L + 10, y + 18 + i * 18)); text(`${l.q} ${l.unit}`, 480, y + 18, 400, 13, undefined, 'right'); text(tk(l.price), 590, y + 18, 400, 13, undefined, 'right'); text(tk(l.sum), R - 10, y + 18, 400, 13, undefined, 'right'); y += h; rule(y - 1); }
    }
    room(150); y += 14;
    for (const [a, b] of totals(o.bill)) { text(a, 480, y + 14, 400, 13, '#56627a', 'right'); text(b, R - 10, y + 14, 400, 13, undefined, 'right'); y += 23; }
    c.fillStyle = '#466510'; c.fillRect(400, y + 6, R - 400, 38); text('Total', 480, y + 31, 700, 16, '#fff', 'right'); text(tk(o.total), R - 10, y + 31, 700, 18, '#fff', 'right'); y += 70;
    if (o.note) { const n = wrap('Your note: ' + o.note, R - L); for (const r of n) { room(19); text(r, L, y); y += 19; } y += 8; }
    room(20); text(note, L, y, 400, 13, '#56627a');
    out.forEach((e, i) => { c = e.getContext('2d'); rule(H - 58); text(`Citizen Bazar. WhatsApp ${phoneOf(C)}`, L, H - 36, 400, 12, '#56627a'); text(`Page ${i + 1} of ${out.length}`, R, H - 36, 400, 12, '#56627a', 'right'); });
    return out;
  }

  // A minimal PDF: one JPEG picture on each A4 page.
  async function pdf(o, C) {
    const imgs = await Promise.all((await pages(o, C)).map(e => new Promise(ok => e.toBlob(async b => ok({ w: e.width, h: e.height, d: new Uint8Array(await b.arrayBuffer()) }), 'image/jpeg', .9))));
    const enc = new TextEncoder(), parts = [], at = []; let len = 0;
    const put = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; }, obj = (n, ...x) => { at[n] = len; put(`${n} 0 obj\n`); x.forEach(put); put('\nendobj\n'); };
    put('%PDF-1.4\n'); obj(1, '<</Type/Catalog/Pages 2 0 R>>'); obj(2, `<</Type/Pages/Count ${imgs.length}/Kids[${imgs.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}]>>`);
    imgs.forEach((m, i) => { const n = 3 + i * 3, s = 'q 595.28 0 0 841.89 0 0 cm /P Do Q'; obj(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 595.28 841.89]/Resources<</XObject<</P ${n + 2} 0 R>>>>/Contents ${n + 1} 0 R>>`); obj(n + 1, `<</Length ${s.length}>>\nstream\n${s}\nendstream`); obj(n + 2, `<</Type/XObject/Subtype/Image/Width ${m.w}/Height ${m.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${m.d.length}>>\nstream\n`, m.d, '\nendstream'); });
    const x = len; put(`xref\n0 ${at.length}\n0000000000 65535 f \n${at.slice(1).map(a => String(a).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size ${at.length}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }
  const download = async (o, C) => { const a = document.createElement('a'); a.href = URL.createObjectURL(await pdf(o, C)); a.download = `Citizen-Bazar-${o.code}.pdf`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
  return { html, download };
})();
