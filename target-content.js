// Target: runs on https://www.target.com/orders (the orders list).
// Only loads www.target.com pages (same origin). Nothing is stored.
(function () {
  'use strict';
  if (window.__tgtExport) return;
  window.__tgtExport = true;
  if (!/^\/orders\/?$/.test(location.pathname)) return; // list page only, not order details

  const T = globalThis.TgtParser;
  const C = globalThis.AmzCsv;
  const K = globalThis.ExportKit;
  const { sleep, politeDelay, isoDaysAgo, Blocked } = K;
  const FRAME_WAIT_MS = 25000;
  const today = () => isoDaysAgo(0);

  const panel = K.makePanel({
    title: 'Export Target orders',
    accent: '#cc0000', accentBorder: '#990000', accentText: '#fff',
    hint: 'First scroll down (or press "Load more") until you see <b></b>. ' +
      'If Target shows online and in-store orders on separate tabs, run the export on each.',
  });

  // ---------- orders list ----------

  const orderAnchors = () => document.querySelectorAll('a[href*="/orders/"]');

  async function collectOrders(cutoff) {
    const rows = await K.loadAll({
      parse: () => T.parseOrderList(document, { today: today() }),
      signature: () => orderAnchors().length + '|' + document.body.textContent.length,
      lastElement: () => [...orderAnchors()].pop() || null,
      moreButton: /^(load|see|show|view) more( orders)?$/i,
      cutoff,
      progress: (r, oldest) => panel.status(`Loading orders… (${r.length} so far, back to ${oldest || '?'})`),
    });
    return rows.filter(r => !r.date || r.date >= cutoff);
  }

  // ---------- order details ----------

  function signInError() {
    return new Blocked('Target asked you to sign in. Sign in, reload the orders page, and press Export again.');
  }

  // 1) Plain fetch: cheap, and enough if the page arrives with its content.
  async function fetchDetail(url) {
    const res = await fetch(url.href, { credentials: 'include' });
    if (/login|signin/i.test(new URL(res.url).pathname)) throw signInError();
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    if (T.isSignInPage(doc)) throw signInError();
    return T.parseOrderDetail(doc, { today: today() });
  }

  // 2) Hidden same-origin frame, so Target's own scripts fill the page in.
  // Sandboxed without allow-top-navigation, so it can't navigate this tab.
  // Kept inside the viewport (nearly transparent) so the browser doesn't
  // pause rendering it.
  async function frameDetail(url) {
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    f.style.cssText = 'position:fixed;left:0;top:0;width:1200px;height:900px;border:0;' +
      'opacity:0.01;pointer-events:none;z-index:2147483646;';
    f.src = url.href;
    document.documentElement.appendChild(f);
    try {
      const end = Date.now() + FRAME_WAIT_MS;
      while (Date.now() < end) {
        await sleep(500);
        let doc = null;
        try { doc = f.contentDocument; } catch (e) { doc = null; }
        if (!doc) return { items: [], error: 'page could not be loaded in a frame' };
        if (doc.location.href === 'about:blank' || !doc.body) continue;
        if (/login|signin/i.test(doc.location.pathname) || T.isSignInPage(doc)) throw signInError();
        if (T.parseOrderDetail(doc, { today: today() }).items.length) {
          await sleep(1000); // let prices and payment details finish rendering
          return T.parseOrderDetail(doc, { today: today() });
        }
      }
      return { items: [], error: 'no items found' };
    } finally {
      f.remove();
    }
  }

  async function loadDetail(href) {
    const url = new URL(href, location.href);
    if (url.origin !== location.origin) return { items: [], error: 'not a target.com link' };
    try {
      const d = await fetchDetail(url);
      if (d.items.length) return d;
    } catch (e) {
      if (e instanceof Blocked) throw e;
    }
    await politeDelay();
    return frameDetail(url);
  }

  // ---------- main ----------

  async function run(days) {
    panel.setBusy(true);
    try {
      const cutoff = isoDaysAgo(days);
      const rows = await collectOrders(cutoff);
      if (!rows.length) throw new Error('No orders found on this page. Is the orders list showing?');

      const txns = [];
      const orders = {};
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        panel.status(`Order ${i + 1} of ${rows.length}: ${r.orderId}`);
        const d = await loadDetail(r.href);
        const total = d.total || r.total;
        orders[r.orderId] = { items: d.items, error: d.error || '' };
        txns.push({
          date: r.date || d.date || '',
          amount: !total ? '' : +total === 0 ? '0.00' : '-' + total,
          merchant: r.kind === 'In store' ? 'Target (in store)' : 'Target',
          card: d.card || '',
          last4: d.last4 || '',
          orderIds: [r.orderId],
          rawText: (r.status ? '[' + r.status + '] ' : '') + r.rawText,
        });
        if (i < rows.length - 1) await politeDelay();
      }

      const stamp = today();
      const opts = { idColumn: 'tcin' };
      panel.download(`target-transactions-${stamp}.csv`, C.transactionsCSV(txns, orders, opts));
      await sleep(800);
      panel.download(`target-items-${stamp}.csv`, C.itemsCSV(txns, orders, opts));

      const missing = Object.values(orders).filter(o => !o.items.length).length;
      panel.status(`Done: ${txns.length} orders` +
        (missing ? `, ${missing} with no items parsed (see raw_text).` : '.'));
    } catch (e) {
      panel.status((e instanceof Blocked ? '' : 'Error: ') + e.message, true);
    } finally {
      panel.setBusy(false);
    }
  }

  panel.onExport(() => run(panel.daysBack()));
})();
