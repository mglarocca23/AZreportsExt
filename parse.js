// Pure, text-based parsers for Amazon pages. Every function takes a DOM
// (Document or Element) and returns plain data: no fetch, no clicks, no clock.
// Works in the browser (as a content script) and in Node with jsdom (tests).
(function (root) {
  'use strict';

  const MON_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  // Full or short month names: "November", "Nov", "Nov.", "Sept"
  const MON = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|' +
    'Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
  // "November 28, 2026", "Nov 28 2026", "Friday, Nov 28" (year inferred)
  const MDY_RE = new RegExp('\\b' + MON + '\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?');
  // "28 November 2026"
  const DMY_RE = new RegExp('\\b(\\d{1,2})\\s+' + MON + ',?\\s+(\\d{4})\\b');
  // "11/28/2026"
  const NUM_RE = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/;
  // A heading that is just "Today" or "Yesterday"
  const REL_RE = /^\s*(Today|Yesterday)\s*$/i;
  const ORDER_ID_RE = /\b[A-Z0-9]{3}-\d{7}-\d{7}\b/g;
  const SIGNED_AMOUNT_RE = /([-+−])\s?\$\s?([\d,]+\.\d{2})/g;
  const ANY_AMOUNT_RE = /\$\s?[\d,]+\.\d{2}/g;
  // "Visa ending in 1234", "Prime Visa ****1234", "Chase Sapphire •••• 1234"
  const CARD_RE = /(\w[\w .&'-]*?)\s*(?:ending in\s*|[*•●∙]+\s*)(\d{4})\b/i;
  const ASIN_RE = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/;
  const RAW_MAX = 500;
  const SHOW_TEXT = 4; // NodeFilter.SHOW_TEXT, without needing the global

  function collapse(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }

  function rootElement(node) {
    return node.documentElement || node; // Document or Element
  }

  function ownerDoc(node) {
    return node.ownerDocument || node;
  }

  function iso(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  function addDays(isoDate, n) {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }

  // First date in `text` as YYYY-MM-DD, or null. `today` (YYYY-MM-DD) is needed
  // for "Today"/"Yesterday" and for dates shown without a year: those take the
  // most recent year that doesn't put them in the future.
  function parseDate(text, today) {
    text = text || '';
    const rel = REL_RE.exec(text);
    if (rel) return today ? addDays(today, /^y/i.test(rel[1]) ? -1 : 0) : null;

    const found = [];
    let m = MDY_RE.exec(text);
    if (m) found.push({ at: m.index, mon: m[1], d: +m[2], y: m[3] ? +m[3] : 0 });
    m = DMY_RE.exec(text);
    if (m) found.push({ at: m.index, mon: m[2], d: +m[1], y: +m[3] });
    m = NUM_RE.exec(text);
    if (m) found.push({ at: m.index, mo: +m[1], d: +m[2], y: +m[3] });
    if (!found.length) return null;

    const f = found.sort((a, b) => a.at - b.at)[0];
    const mo = f.mo || MON_KEYS.indexOf(f.mon.slice(0, 3).toLowerCase()) + 1;
    if (f.y) return iso(f.y, mo, f.d);
    if (!today) return null;
    const y = +today.slice(0, 4);
    const guess = iso(y, mo, f.d);
    return guess && guess > today ? iso(y - 1, mo, f.d) : guess;
  }

  function orderIdsIn(text) {
    return [...new Set((text || '').match(ORDER_ID_RE) || [])];
  }

  function signedAmountsIn(text) {
    const out = [];
    for (const m of (text || '').matchAll(SIGNED_AMOUNT_RE)) {
      const sign = m[1] === '+' ? '' : '-';
      out.push(sign + m[2].replace(/,/g, ''));
    }
    return out;
  }

  function amountsIn(text) {
    return ((text || '').match(ANY_AMOUNT_RE) || []).map(a => a.replace(/[$\s,]/g, ''));
  }

  function asinFromHref(href) {
    const m = ASIN_RE.exec(href || '');
    return m ? m[1] : null;
  }

  function textNodes(node) {
    const el = rootElement(node);
    const walker = ownerDoc(node).createTreeWalker(el, SHOW_TEXT);
    const out = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (p && /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(p.tagName)) continue;
      out.push(n);
    }
    return out;
  }

  function parseCard(container) {
    // Try one text node at a time first so neighbouring text (amounts,
    // order numbers) can't leak into the card name.
    for (const n of textNodes(container)) {
      const card = matchCard(n.nodeValue);
      if (card) return card;
    }
    // Split across tags ("<span>Visa</span> <span>••••</span> <span>1234</span>"):
    // use the smallest element whose text matches.
    let best = null;
    for (const el of container.querySelectorAll('*')) {
      const t = collapse(el.textContent);
      if (t.length > 80 || (best && t.length >= best.len)) continue;
      const card = matchCard(t);
      if (card) best = { len: t.length, card };
    }
    return best ? best.card : { card: '', last4: '' };
  }

  function matchCard(text) {
    const m = CARD_RE.exec(text || '');
    if (!m) return null;
    const card = collapse(m[1]).replace(/^[^A-Za-z]+/, '');
    return { card, last4: m[2] };
  }

  // Smallest ancestor of `node` holding a signed amount, widened while the
  // parent still names at most one order and holds no extra amounts (the
  // amount check keeps the two charges of a split payment apart).
  function transactionContainer(node, stopAt) {
    let el = node.parentElement;
    while (el && signedAmountsIn(el.textContent).length === 0) {
      if (el === stopAt) return null;
      el = el.parentElement;
    }
    if (!el) return null;
    const count = signedAmountsIn(el.textContent).length;
    while (el !== stopAt && el.parentElement) {
      const t = el.parentElement.textContent;
      if (orderIdsIn(t).length > 1 || signedAmountsIn(t).length !== count) break;
      el = el.parentElement;
    }
    return el;
  }

  // Transactions page (/cpe/yourpayments/transactions). One row per charge or
  // refund; a row can list several orders, and an order can appear in several rows.
  // opts.today (YYYY-MM-DD) lets dates without a year, "Today" and "Yesterday" resolve.
  function parseTransactions(doc, opts) {
    const today = (opts && opts.today) || '';
    const top = rootElement(doc);
    const found = new Map(); // container -> date heading seen when first reached
    let currentDate = '';
    for (const n of textNodes(doc)) {
      const text = n.nodeValue;
      let d = parseDate(text, today);
      // A heading split across tags ("<span>Nov</span> <span>28</span>"):
      // try the parent's text when it is short enough to be just a heading.
      const parentText = n.parentElement && n.parentElement.textContent;
      if (!d && parentText && parentText.length <= 40) d = parseDate(parentText, today);
      if (d) currentDate = d;
      if (!orderIdsIn(text).length) continue;
      const c = transactionContainer(n, top);
      if (c && !found.has(c)) found.set(c, currentDate);
    }
    const containers = [...found.keys()].filter(
      c => !containersHaveAncestor(c, found));
    return containers.map(c => {
      const raw = collapse(c.textContent);
      const { card, last4 } = parseCard(c);
      return {
        // A date inside the row wins; otherwise the heading above it.
        date: parseDate(raw, today) || found.get(c),
        merchant: parseMerchant(c),
        amount: signedAmountsIn(raw)[0] || '',
        card,
        last4,
        orderIds: orderIdsIn(raw),
        rawText: raw.slice(0, RAW_MAX),
      };
    });
  }

  // The row heading reads "Dec 09, 2025 · AMZN Mktp US": the merchant is what
  // follows the "·" after the date, in the same text node or the next one.
  function parseMerchant(container) {
    const nodes = textNodes(container).map(n => n.nodeValue);
    let seenDate = false;
    for (let i = 0; i < nodes.length; i++) {
      const t = nodes[i];
      const dot = t.indexOf('·');
      if (dot < 0) { if (parseDate(t, '2000-01-01')) seenDate = true; continue; }
      if (!seenDate && !parseDate(t.slice(0, dot), '2000-01-01')) continue;
      let name = collapse(t.slice(dot + 1));
      for (let j = i + 1; !name && j < nodes.length; j++) name = collapse(nodes[j]);
      return name;
    }
    return '';
  }

  function containersHaveAncestor(c, found) {
    for (let p = c.parentElement; p; p = p.parentElement) if (found.has(p)) return true;
    return false;
  }

  const SKIP_SECTIONS = '[id*="carousel" i],[class*="carousel" i],[id*="sims" i],[class*="sims" i],[id*="recommend" i],[class*="recommend" i]';

  // Order details (/gp/your-account/order-details?orderID=...) or the digital
  // order summary. Items are product links; price only when unambiguous.
  function parseOrderItems(doc) {
    const byAsin = new Map();
    for (const a of rootElement(doc).querySelectorAll('a[href]')) {
      const asin = asinFromHref(a.getAttribute('href'));
      if (!asin || a.closest(SKIP_SECTIONS)) continue;
      const img = a.querySelector('img[alt]');
      const title = collapse(a.textContent) || collapse(img && img.getAttribute('alt'));
      const { price, rawText } = itemPrice(a, asin);
      const prev = byAsin.get(asin);
      if (!prev) {
        byAsin.set(asin, { asin, title, price, rawText });
      } else {
        if (title.length > prev.title.length) prev.title = title;
        if (!prev.price && price) { prev.price = price; prev.rawText = rawText; }
      }
    }
    return [...byAsin.values()];
  }

  function itemPrice(anchor, asin) {
    for (let el = anchor.parentElement; el; el = el.parentElement) {
      const asins = new Set();
      for (const a of el.querySelectorAll('a[href]')) {
        const x = asinFromHref(a.getAttribute('href'));
        if (x && !a.closest(SKIP_SECTIONS)) asins.add(x);
      }
      if (asins.size > 1 || !asins.has(asin)) break;
      const raw = collapse(el.textContent);
      const amounts = amountsIn(raw);
      if (amounts.length > 2) break;
      if (amounts.length) return { price: amounts[0], rawText: raw.slice(0, RAW_MAX) };
    }
    return { price: '', rawText: collapse(anchor.parentElement && anchor.parentElement.textContent).slice(0, RAW_MAX) };
  }

  // Print invoice (/gp/css/summary/print.html?orderID=...): rows like
  // "1 of: Title  Sold by: ...  $12.34". No ASINs on this page.
  function parseInvoiceItems(doc) {
    const out = [];
    for (const tr of rootElement(doc).querySelectorAll('tr')) {
      if (tr.querySelector('tr')) continue; // innermost rows only
      const raw = collapse(tr.textContent);
      const m = /^(\d+)\s+of:\s*(.*)$/i.exec(raw);
      if (!m) continue;
      const title = m[2]
        // <br> adds no space to textContent, so don't require one before the label
        .split(/\s*(?:Sold by|Condition|Supplied by|Business Price)\s*:/i)[0]
        .replace(/\s*\$[\d,]+\.\d{2}\s*$/, '');
      const amounts = amountsIn(raw);
      out.push({
        asin: '',
        title: (m[1] !== '1' ? m[1] + ' x ' : '') + collapse(title),
        price: amounts.length === 1 ? amounts[0] : '',
        rawText: raw.slice(0, RAW_MAX),
      });
    }
    return out;
  }

  // Sign-in or robot-check page returned instead of the page we asked for.
  function isBlockedPage(doc) {
    const el = rootElement(doc);
    if (el.querySelector('form[name="signIn"], #ap_email, #ap_password, form[action*="validateCaptcha"]')) return true;
    return /Enter the characters you see below|Type the characters you see in this image/i.test(el.textContent || '');
  }

  const Parser = {
    parseTransactions, parseOrderItems, parseInvoiceItems, isBlockedPage,
    parseDate, orderIdsIn, signedAmountsIn, asinFromHref, collapse,
    // generic helpers, also used by target-parse.js
    cardIn: parseCard, amountsIn, textNodes,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Parser;
  else root.AmzParser = Parser;
})(typeof globalThis !== 'undefined' ? globalThis : this);
