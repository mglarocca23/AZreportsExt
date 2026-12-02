// Pure, text-based parsers for Amazon pages. Every function takes a DOM
// (Document or Element) and returns plain data: no fetch, no clicks, no clock.
// Works in the browser (as a content script) and in Node with jsdom (tests).
(function (root) {
  'use strict';

  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
  const DATE_RE = new RegExp('\\b(' + MONTHS.join('|') + ')\\s+(\\d{1,2}),\\s+(\\d{4})\\b');
  const ORDER_ID_RE = /\b[A-Z0-9]{3}-\d{7}-\d{7}\b/g;
  const SIGNED_AMOUNT_RE = /([-+−])\s?\$\s?([\d,]+\.\d{2})/g;
  const ANY_AMOUNT_RE = /\$\s?[\d,]+\.\d{2}/g;
  const CARD_RE = /(\w[\w .&]*?)\s*(?:ending in\s*|\*+\s*)(\d{4})/i;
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

  function parseDate(text) {
    const m = DATE_RE.exec(text);
    if (!m) return null;
    const mm = String(MONTHS.indexOf(m[1]) + 1).padStart(2, '0');
    return m[3] + '-' + mm + '-' + m[2].padStart(2, '0');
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
    return matchCard(collapse(container.textContent)) || { card: '', last4: '' };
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
  function parseTransactions(doc) {
    const top = rootElement(doc);
    const found = new Map(); // container -> date seen when first reached
    let currentDate = '';
    for (const n of textNodes(doc)) {
      const text = n.nodeValue;
      const d = parseDate(text);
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
        date: found.get(c),
        amount: signedAmountsIn(raw)[0] || '',
        card,
        last4,
        orderIds: orderIdsIn(raw),
        rawText: raw.slice(0, RAW_MAX),
      };
    });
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
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Parser;
  else root.AmzParser = Parser;
})(typeof globalThis !== 'undefined' ? globalThis : this);
