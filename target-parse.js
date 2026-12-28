// Pure, text-based parsers for Target's order pages (https://www.target.com/orders).
// A DOM in, plain data out. Reuses the generic helpers in parse.js.
(function (root) {
  'use strict';

  const P = (typeof module !== 'undefined' && module.exports) ? require('./parse.js') : root.AmzParser;
  const { collapse, parseDate, amountsIn, cardIn } = P;

  // /orders/912001234567890, /orders/stores/1234-5678-... (in-store receipts)
  const ORDER_HREF_RE = /\/orders\/(stores\/)?([A-Za-z0-9][A-Za-z0-9-]{5,})\/?(?:[?#]|$)/;
  // Product links: /p/some-product-name/-/A-12345678
  const TCIN_RE = /\/-\/A-(\d{5,})\b/;
  const TOTAL_RE = /\b(?:Order total|Total)\b\s*:?\s*\$\s?([\d,]+\.\d{2})/gi;
  const RAW_MAX = 500;
  const SKIP = '[id*="carousel" i],[class*="carousel" i],[id*="recommend" i],[class*="recommend" i],[data-test*="recommend" i]';

  function rootElement(node) { return node.documentElement || node; }

  function orderLinks(el) {
    const out = [];
    for (const a of el.querySelectorAll('a[href]')) {
      const m = ORDER_HREF_RE.exec(a.getAttribute('href'));
      if (m) out.push({ a, id: m[2], store: !!m[1] });
    }
    return out;
  }

  function distinctOrders(el) {
    return new Set(orderLinks(el).map(l => l.id)).size;
  }

  // Smallest ancestor of an order link that shows a $ amount, widened while
  // its parent still holds only this order and no extra amounts.
  function orderCard(a, stopAt) {
    let el = a.parentElement;
    while (el && el !== stopAt && amountsIn(el.textContent).length === 0) el = el.parentElement;
    if (!el || distinctOrders(el) > 1) return null;
    const count = amountsIn(el.textContent).length;
    while (el !== stopAt && el.parentElement) {
      const p = el.parentElement;
      if (distinctOrders(p) > 1 || amountsIn(p.textContent).length !== count) break;
      el = p;
    }
    return el;
  }

  function totalIn(text) {
    let last = '';
    for (const m of text.matchAll(TOTAL_RE)) last = m[1].replace(/,/g, '');
    return last;
  }

  // Orders list. One row per order: { orderId, kind, date, total, status, href, rawText }
  function parseOrderList(doc, opts) {
    const today = (opts && opts.today) || '';
    const top = rootElement(doc);
    const rows = new Map();
    for (const { a, id, store } of orderLinks(top)) {
      if (rows.has(id) || a.closest(SKIP)) continue;
      const card = orderCard(a, top);
      if (!card) continue;
      const raw = collapse(card.textContent);
      const status = (/\b(Cancel+ed|Returned|Refunded|Partially refunded)\b/i.exec(raw) || [])[0] || '';
      rows.set(id, {
        orderId: id,
        kind: store ? 'In store' : 'Online',
        date: parseDate(raw, today) || '',
        total: totalIn(raw) || (amountsIn(raw)[0] || ''),
        status,
        href: a.getAttribute('href'),
        rawText: raw.slice(0, RAW_MAX),
      });
    }
    return [...rows.values()];
  }

  // Order details page (or in-store receipt). Items are product links; price
  // only when unambiguous, quantity from a "Qty" label next to the item.
  function parseOrderDetail(doc, opts) {
    const today = (opts && opts.today) || '';
    const top = rootElement(doc);
    const byTcin = new Map();
    for (const a of top.querySelectorAll('a[href]')) {
      const m = TCIN_RE.exec(a.getAttribute('href'));
      if (!m || a.closest(SKIP)) continue;
      const tcin = m[1];
      const img = a.querySelector('img[alt]');
      const title = collapse(a.textContent) || collapse(img && img.getAttribute('alt'));
      const { price, qty, rawText } = itemDetails(a, tcin);
      const prev = byTcin.get(tcin);
      if (!prev) {
        byTcin.set(tcin, { asin: tcin, title, price, qty, rawText });
      } else {
        if (title.length > prev.title.length) prev.title = title;
        if (!prev.price && price) { prev.price = price; prev.rawText = rawText; }
        if (prev.qty === 1 && qty > 1) prev.qty = qty;
      }
    }
    const items = [...byTcin.values()].map(it => ({
      asin: it.asin, // item id (Target TCIN); named like the Amazon field so the CSV code is shared
      title: (it.qty > 1 ? it.qty + ' x ' : '') + it.title,
      price: it.price,
      rawText: it.rawText,
    }));

    const text = collapse(top.textContent);
    const placed = /\b(?:Placed|Ordered|Purchased)\b(?:\s+on)?\s+(.{6,30})/i.exec(text);
    const { card, last4 } = cardIn(top.querySelector('body') || top);
    return {
      items,
      card,
      last4,
      total: totalIn(text),
      date: (placed && parseDate(placed[1], today)) || '',
    };
  }

  function tcinsIn(el) {
    const s = new Set();
    for (const a of el.querySelectorAll('a[href]')) {
      const m = TCIN_RE.exec(a.getAttribute('href'));
      if (m && !a.closest(SKIP)) s.add(m[1]);
    }
    return s;
  }

  function itemDetails(anchor, tcin) {
    let price = '', priceRaw = '', box = anchor.parentElement, priceDone = false;
    for (let el = anchor.parentElement; el; el = el.parentElement) {
      const ids = tcinsIn(el);
      if (ids.size > 1 || !ids.has(tcin)) break;
      box = el;
      if (priceDone) continue;
      const raw = collapse(el.textContent);
      const amounts = amountsIn(raw);
      if (amounts.length > 2) priceDone = true;
      else if (amounts.length) { price = amounts[0]; priceRaw = raw; priceDone = true; }
    }
    const boxText = collapse(box && box.textContent);
    const q = /\bQty:?\s*(\d+)/i.exec(boxText) || /\bQuantity:?\s*(\d+)/i.exec(boxText);
    return { price, qty: q ? +q[1] : 1, rawText: (priceRaw || boxText).slice(0, RAW_MAX) };
  }

  // A sign-in page shown instead of the orders.
  function isSignInPage(doc) {
    return !!rootElement(doc).querySelector('input[type="password"]');
  }

  const TargetParser = { parseOrderList, parseOrderDetail, isSignInPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = TargetParser;
  else root.TgtParser = TargetParser;
})(typeof globalThis !== 'undefined' ? globalThis : this);
