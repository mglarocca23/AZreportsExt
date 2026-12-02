// Panel + flow. Runs on https://www.amazon.com/cpe/yourpayments/*.
// Only talks to www.amazon.com (relative URLs). Nothing is stored except a
// short-lived resume record in this tab's sessionStorage, used only if
// "Next page" reloads the whole page; it is cleared when the export ends.
(function () {
  'use strict';
  if (window.__amzTxnExport) return;
  window.__amzTxnExport = true;

  const P = globalThis.AmzParser;
  const C = globalThis.AmzCsv;
  const STATE_KEY = 'amzTxnExport.v1';
  const PAGE_WAIT_MS = 15000;
  const MAX_PAGES = 200;

  // ---------- panel ----------

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      .box { font: 13px/1.4 system-ui, -apple-system, sans-serif; color: #111;
        background: #fff; border: 1px solid #c8c8c8; border-radius: 10px;
        box-shadow: 0 4px 16px rgba(0,0,0,.18); padding: 12px; width: 260px; }
      .title { font-weight: 600; margin-bottom: 8px; }
      label { display: flex; align-items: center; gap: 8px; }
      input { width: 64px; padding: 4px 6px; font: inherit; }
      button { margin-top: 10px; width: 100%; padding: 7px; font: inherit; font-weight: 600;
        border: 1px solid #a88734; border-radius: 6px; background: #f7ca00; cursor: pointer; }
      button:disabled { opacity: .5; cursor: default; }
      .status { margin-top: 8px; color: #444; white-space: pre-wrap; word-break: break-word; }
      .err { color: #b12704; }
    </style>
    <div class="box">
      <div class="title">Export transactions</div>
      <label>Days back <input id="days" type="number" min="1" max="3650" value="90"></label>
      <button id="go">Export CSV</button>
      <div class="status" id="status">Ready.</div>
    </div>`;
  document.documentElement.appendChild(host);
  const $days = shadow.getElementById('days');
  const $go = shadow.getElementById('go');
  const $status = shadow.getElementById('status');

  function status(msg, isError) {
    $status.textContent = msg;
    $status.className = 'status' + (isError ? ' err' : '');
  }

  // ---------- small helpers ----------

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const politeDelay = () => sleep(500 + Math.random() * 500); // ~700 ms average

  function isoDaysAgo(days) {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function loadState() {
    try { return JSON.parse(sessionStorage.getItem(STATE_KEY)); } catch (e) { return null; }
  }
  function saveState(s) {
    try { sessionStorage.setItem(STATE_KEY, JSON.stringify(s)); } catch (e) { /* resume just won't work */ }
  }
  function clearState() {
    try { sessionStorage.removeItem(STATE_KEY); } catch (e) { /* nothing to clear */ }
  }

  class Blocked extends Error {}

  // ---------- pagination ----------

  function isDisabled(el) {
    return el.disabled || el.getAttribute('aria-disabled') === 'true' ||
      /\bdisabled\b/i.test(el.className || '') ||
      !!el.closest('.a-disabled, [aria-disabled="true"]');
  }

  function findNextButton() {
    for (const el of document.querySelectorAll('input, button, a, [role="button"]')) {
      const label = [el.getAttribute('name'), el.getAttribute('value'),
        el.getAttribute('aria-label'), el.textContent].join(' ');
      if (/NextPage/i.test(label) || /^\s*Next\b/i.test(el.textContent || el.value || '')) {
        return isDisabled(el) ? null : el;
      }
    }
    return null;
  }

  function pageSignature() {
    return P.orderIdsIn(document.body.textContent).join(',') + '|' + document.body.textContent.length;
  }

  async function waitForChange(before) {
    const end = Date.now() + PAGE_WAIT_MS;
    while (Date.now() < end) {
      await sleep(250);
      if (pageSignature() !== before) {
        await sleep(400); // let the rest of the new page settle
        return true;
      }
    }
    return false;
  }

  function txnKey(t) {
    return [t.date, t.amount, t.last4, t.orderIds.join(','), t.rawText].join('|');
  }

  async function collectTransactions(state) {
    while (true) {
      const seen = new Set(state.txns.map(txnKey));
      const pageTxns = P.parseTransactions(document);
      for (const t of pageTxns) if (!seen.has(txnKey(t))) state.txns.push(t);
      state.pages += 1;
      const inRange = state.txns.filter(t => !t.date || t.date >= state.cutoff).length;
      status(`Page ${state.pages}: ${inRange} transactions in range so far…`);

      const dates = pageTxns.map(t => t.date).filter(Boolean).sort();
      if (dates.length && dates[0] < state.cutoff) break;
      if (state.pages >= MAX_PAGES) break;
      const next = findNextButton();
      if (!next) break;

      const before = pageSignature();
      saveState(state); // in case the click reloads the page
      next.click();
      if (!(await waitForChange(before))) {
        state.note = 'Next page did not load in time; exported what was found.';
        break;
      }
    }
    state.txns = state.txns.filter(t => !t.date || t.date >= state.cutoff);
    state.phase = 'orders';
    saveState(state);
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
      status(`Order ${n} of ${ids.length}: ${id}`);
      state.orders[id] = await fetchOrder(id);
      saveState(state);
      if (n < ids.length) await politeDelay();
    }
  }

  // ---------- download ----------

  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    shadow.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---------- main ----------

  async function run(state) {
    $go.disabled = true;
    try {
      if (state.phase === 'pages') await collectTransactions(state);
      await fetchOrders(state);

      const stamp = isoDaysAgo(0);
      download(`amazon-transactions-${stamp}.csv`, C.transactionsCSV(state.txns, state.orders));
      await sleep(800);
      download(`amazon-items-${stamp}.csv`, C.itemsCSV(state.txns, state.orders));

      const missing = Object.values(state.orders).filter(o => !o.items.length).length;
      let msg = `Done: ${state.txns.length} transactions, ${Object.keys(state.orders).length} orders` +
        (missing ? `, ${missing} with no items parsed (see raw_text).` : '.');
      if (state.note) msg += '\n' + state.note;
      status(msg);
    } catch (e) {
      status((e instanceof Blocked ? '' : 'Error: ') + e.message, true);
    } finally {
      clearState();
      $go.disabled = false;
    }
  }

  $go.addEventListener('click', () => {
    const days = Math.max(1, Math.min(3650, parseInt($days.value, 10) || 90));
    run({ cutoff: isoDaysAgo(days), days, phase: 'pages', pages: 0, txns: [], orders: {}, note: '' });
  });

  // Resume if "Next page" reloaded the page mid-export.
  const saved = loadState();
  if (saved && saved.cutoff) {
    $days.value = saved.days;
    status('Resuming export…');
    setTimeout(() => run(saved), 800);
  }
})();
