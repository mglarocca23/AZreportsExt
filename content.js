// Amazon: runs on https://www.amazon.com/cpe/yourpayments/*.
// Only talks to www.amazon.com (relative URLs). Nothing is stored except a
// short-lived resume record in this tab's sessionStorage, used only if
// "Next page" reloads the whole page; it is cleared when the export ends.
(function () {
  'use strict';
  if (window.__amzTxnExport) return;
  window.__amzTxnExport = true;

  const P = globalThis.AmzParser;
  const C = globalThis.AmzCsv;
  const K = globalThis.ExportKit;
  const { sleep, politeDelay, isoDaysAgo, Blocked } = K;
  const PAGE_WAIT_MS = 15000;
  const MAX_PAGES = 200;
  const store = K.stateStore('amzTxnExport.v1');

  const panel = K.makePanel({
    title: 'Export Amazon transactions',
    accent: '#f7ca00', accentBorder: '#a88734',
    hint: 'First scroll down the list until you see <b></b>. Older transactions only appear as you scroll.',
  });

  // ---------- pagination ----------

  function findNextButton() {
    for (const el of document.querySelectorAll('input, button, a, [role="button"]')) {
      const label = [el.getAttribute('name'), el.getAttribute('value'),
        el.getAttribute('aria-label'), el.textContent].join(' ');
      if (/NextPage/i.test(label) || /^\s*Next\b/i.test(el.textContent || el.value || '')) {
        return K.isDisabled(el) ? null : el;
      }
    }
    return null;
  }

  function pageSignature() {
    return P.orderIdsIn(document.body.textContent).join(',') + '|' + document.body.textContent.length;
  }

  function lastOrderElement() {
    let last = null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (P.orderIdsIn(n.nodeValue).length) last = n.parentElement;
    }
    return last;
  }

  const parsePage = () => P.parseTransactions(document, { today: isoDaysAgo(0) });

  function txnKey(t) {
    return [t.date, t.amount, t.last4, t.orderIds.join(','), t.rawText].join('|');
  }

  async function collectTransactions(state) {
    while (true) {
      const seen = new Set(state.txns.map(txnKey));
      const pageTxns = await K.loadAll({
        parse: parsePage,
        signature: pageSignature,
        lastElement: lastOrderElement,
        moreButton: /^(see|show|load|view) more( transactions)?$/i,
        cutoff: state.cutoff,
        progress: (rows, oldest) => panel.status(
          `Page ${state.pages + 1}: loading more… (${rows.length} so far, back to ${oldest || '?'})`),
      });
      for (const t of pageTxns) if (!seen.has(txnKey(t))) state.txns.push(t);
      state.pages += 1;
      const inRange = state.txns.filter(t => !t.date || t.date >= state.cutoff).length;
      panel.status(`Page ${state.pages}: ${inRange} transactions in range so far…`);

      const oldest = K.oldestDate(pageTxns);
      if (oldest && oldest < state.cutoff) break;
      if (state.pages >= MAX_PAGES) break;
      const next = findNextButton();
      if (!next) break;

      const before = pageSignature();
      store.save(state); // in case the click reloads the page
      next.click();
      if (!(await K.waitForChange(pageSignature, before, PAGE_WAIT_MS))) {
        state.note = 'Next page did not load in time; exported what was found.';
        break;
      }
    }
    state.txns = state.txns.filter(t => !t.date || t.date >= state.cutoff);
    state.phase = 'orders';
    store.save(state);
  }

  // ---------- order details ----------

  async function fetchDoc(path) {
    const res = await fetch(path, { credentials: 'include' });
    if (/\/ap\/signin|\/errors\/validateCaptcha/i.test(res.url)) {
      throw new Blocked('Amazon asked you to sign in (or a robot check). Sign in in this tab, reload, and press Export again.');
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    if (P.isBlockedPage(doc)) {
      throw new Blocked('Amazon showed a sign-in or robot-check page. Open any Amazon page, complete it, then press Export again.');
    }
    return doc;
  }

  async function fetchOrder(id) {
    const q = encodeURIComponent(id);
    const tries = [['/gp/your-account/order-details?orderID=' + q, P.parseOrderItems]];
    if (id.startsWith('D')) tries.push(['/gp/digital/your-account/order-summary.html?orderID=' + q, P.parseOrderItems]);
    tries.push(['/gp/css/summary/print.html?orderID=' + q, P.parseInvoiceItems]);

    let lastError = '';
    for (let i = 0; i < tries.length; i++) {
      if (i > 0) await politeDelay();
      try {
        const items = tries[i][1](await fetchDoc(tries[i][0]));
        if (items.length) return { items, error: '' };
      } catch (e) {
        if (e instanceof Blocked) throw e;
        lastError = e.message;
      }
    }
    return { items: [], error: lastError || 'no items found' };
  }

  async function fetchOrders(state) {
    const ids = [...new Set(state.txns.flatMap(t => t.orderIds))];
    let n = 0;
    for (const id of ids) {
      n += 1;
      if (state.orders[id]) continue;
      panel.status(`Order ${n} of ${ids.length}: ${id}`);
      state.orders[id] = await fetchOrder(id);
      store.save(state);
      if (n < ids.length) await politeDelay();
    }
  }

  // ---------- main ----------

  async function run(state) {
    panel.setBusy(true);
    try {
      if (state.phase === 'pages') await collectTransactions(state);
      await fetchOrders(state);

      const stamp = isoDaysAgo(0);
      panel.download(`amazon-transactions-${stamp}.csv`, C.transactionsCSV(state.txns, state.orders));
      await sleep(800);
      panel.download(`amazon-items-${stamp}.csv`, C.itemsCSV(state.txns, state.orders));

      const missing = Object.values(state.orders).filter(o => !o.items.length).length;
      let msg = `Done: ${state.txns.length} transactions, ${Object.keys(state.orders).length} orders` +
        (missing ? `, ${missing} with no items parsed (see raw_text).` : '.');
      if (state.note) msg += '\n' + state.note;
      panel.status(msg);
    } catch (e) {
      panel.status((e instanceof Blocked ? '' : 'Error: ') + e.message, true);
    } finally {
      store.clear();
      panel.setBusy(false);
    }
  }

  panel.onExport(() => {
    const days = panel.daysBack();
    run({ cutoff: isoDaysAgo(days), days, phase: 'pages', pages: 0, txns: [], orders: {}, note: '' });
  });

  // Resume if "Next page" reloaded the page mid-export.
  const saved = store.load();
  if (saved && saved.cutoff) {
    panel.setDays(saved.days);
    panel.status('Resuming export…');
    setTimeout(() => run(saved), 800);
  }
})();
