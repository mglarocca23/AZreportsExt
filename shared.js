// Shared browser helpers for the Amazon and Target content scripts:
// the floating panel, lazy-load scrolling, waiting for the page, downloads.
// Nothing here talks to the network.
(function (root) {
  'use strict';

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const politeDelay = () => sleep(500 + Math.random() * 500); // ~700 ms average

  function isoDaysAgo(days) {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function longDate(isoDate) {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }

  class Blocked extends Error {}

  // ---------- panel ----------

  // opts: { title, accent, accentBorder, hint(cutoffLongDate) -> HTML string with one <b></b> }
  function makePanel(opts) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        .box { font: 13px/1.4 system-ui, -apple-system, sans-serif; color: #111;
          background: #fff; border: 1px solid #c8c8c8; border-radius: 10px;
          box-shadow: 0 4px 16px rgba(0,0,0,.18); padding: 12px; width: 270px; }
        .title { font-weight: 600; margin-bottom: 8px; }
        label { display: flex; align-items: center; gap: 8px; }
        input { width: 64px; padding: 4px 6px; font: inherit; }
        button { margin-top: 10px; width: 100%; padding: 7px; font: inherit; font-weight: 600;
          border: 1px solid ${opts.accentBorder}; border-radius: 6px; background: ${opts.accent};
          color: ${opts.accentText || '#111'}; cursor: pointer; }
        button:disabled { opacity: .5; cursor: default; }
        .status { margin-top: 8px; color: #444; white-space: pre-wrap; word-break: break-word; }
        .err { color: #b12704; }
        .hint { margin-top: 8px; color: #444; }
        .hint b { color: #111; }
      </style>
      <div class="box">
        <div class="title"></div>
        <label>Days back <input id="days" type="number" min="1" max="3650" value="90"></label>
        <div class="hint" id="hint"></div>
        <button id="go">Export CSV</button>
        <div class="status" id="status">Ready.</div>
      </div>`;
    shadow.querySelector('.title').textContent = opts.title;
    document.documentElement.appendChild(host);
    const $days = shadow.getElementById('days');
    const $go = shadow.getElementById('go');
    const $status = shadow.getElementById('status');
    const $hint = shadow.getElementById('hint');

    const daysBack = () => Math.max(1, Math.min(3650, parseInt($days.value, 10) || 90));
    function updateHint() {
      $hint.innerHTML = opts.hint;
      $hint.querySelector('b').textContent = longDate(isoDaysAgo(daysBack()));
    }
    $days.addEventListener('input', updateHint);
    updateHint();

    return {
      daysBack,
      setDays(n) { $days.value = n; updateHint(); },
      status(msg, isError) {
        $status.textContent = msg;
        $status.className = 'status' + (isError ? ' err' : '');
      },
      setBusy(busy) { $go.disabled = busy; },
      onExport(fn) { $go.addEventListener('click', fn); },
      download(name, text) {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        shadow.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      },
    };
  }

  // ---------- buttons ----------

  function isDisabled(el) {
    return el.disabled || el.getAttribute('aria-disabled') === 'true' ||
      /\bdisabled\b/i.test(typeof el.className === 'string' ? el.className : '') ||
      !!el.closest('.a-disabled, [aria-disabled="true"]');
  }

  // First enabled input/button/link whose visible label matches `re`.
  function findButton(re) {
    for (const el of document.querySelectorAll('input, button, a, [role="button"]')) {
      const label = (el.textContent || el.value || el.getAttribute('aria-label') || '').trim();
      if (re.test(label) && !isDisabled(el)) return el;
    }
    return null;
  }

  // ---------- waiting and scrolling ----------

  async function waitForChange(signature, before, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await sleep(250);
      if (signature() !== before) {
        await sleep(400); // let the rest of the new batch settle
        return true;
      }
    }
    return false;
  }

  // Scroll the window and every scrolling container around `lastEl` to the
  // very bottom, so a lazy loader's trigger comes into view.
  // nudge: first back off a little, to re-fire loaders that only react to change.
  async function scrollToEnd(lastEl, nudge) {
    const scrollers = [document.scrollingElement];
    for (let el = lastEl; el && el !== document.body; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 1) scrollers.unshift(el);
    }
    if (nudge) {
      for (const s of scrollers) s.scrollTop = Math.max(0, s.scrollHeight - s.clientHeight - 400);
      await sleep(300);
    }
    for (const s of scrollers) s.scrollTop = s.scrollHeight;
  }

  function oldestDate(rows) {
    return rows.map(t => t.date).filter(Boolean).sort()[0] || '';
  }

  // Keep loading more rows (a "Load more" button, else scrolling) until we
  // reach the cutoff date or nothing new loads twice in a row.
  // o: { parse() -> rows with .date, signature(), lastElement(), moreButton: RegExp,
  //      cutoff, progress(rows, oldest) }
  async function loadAll(o) {
    let rows = o.parse();
    let quiet = 0;
    for (let i = 0; i < 500 && quiet < 2; i++) {
      const oldest = oldestDate(rows);
      if (oldest && oldest < o.cutoff) break;
      o.progress(rows, oldest);
      const before = o.signature();
      const more = findButton(o.moreButton);
      if (more) more.click(); else await scrollToEnd(o.lastElement(), quiet > 0);
      if (await waitForChange(o.signature, before, 4000)) {
        quiet = 0;
        rows = o.parse();
      } else {
        quiet += 1;
      }
    }
    return rows;
  }

  // ---------- short-lived resume record (this tab only) ----------

  function stateStore(key) {
    return {
      load() { try { return JSON.parse(sessionStorage.getItem(key)); } catch (e) { return null; } },
      save(s) { try { sessionStorage.setItem(key, JSON.stringify(s)); } catch (e) { /* resume just won't work */ } },
      clear() { try { sessionStorage.removeItem(key); } catch (e) { /* nothing to clear */ } },
    };
  }

  root.ExportKit = {
    sleep, politeDelay, isoDaysAgo, longDate, Blocked, makePanel, isDisabled, findButton,
    waitForChange, scrollToEnd, oldestDate, loadAll, stateStore,
  };
})(globalThis);
