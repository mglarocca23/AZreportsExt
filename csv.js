// CSV building. Pure: plain data in, string out.
(function (root) {
  'use strict';

  const BOM = '﻿';
  const NUMBER_RE = /^[-+]?\d+(\.\d+)?$/;

  function csvField(v) {
    let s = v == null ? '' : String(v);
    // Stop spreadsheets from running text as a formula; leave real numbers alone.
    if (/^[=+\-@\t\r]/.test(s) && !NUMBER_RE.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCSV(header, rows) {
    return BOM + [header, ...rows].map(r => r.map(csvField).join(',')).join('\r\n') + '\r\n';
  }

  function itemLabel(it) {
    let s = it.title || '(untitled)';
    if (it.asin) s += ' (' + it.asin + ')';
    if (it.price) s += ' $' + it.price;
    return s;
  }

  // txns: [{date, amount, merchant, card, last4, orderIds, rawText}]
  // orders: { [orderId]: { items: [{title, asin, price, rawText}], error } }
  // `asin` holds the store's item id (Amazon ASIN, Target TCIN); opts.idColumn
  // names that column in items.csv (default "asin").
  function transactionsCSV(txns, orders) {
    const header = ['date', 'amount', 'merchant', 'card', 'last4', 'order_ids', 'items', 'item_count', 'raw_text'];
    const rows = txns.map(t => {
      const items = t.orderIds.flatMap(id => (orders[id] && orders[id].items) || []);
      return [t.date, t.amount, t.merchant, t.card, t.last4, t.orderIds.join(' | '),
        items.map(itemLabel).join(' | '), items.length, t.rawText];
    });
    return toCSV(header, rows);
  }

  function itemsCSV(txns, orders, opts) {
    const idColumn = (opts && opts.idColumn) || 'asin';
    const header = ['date', 'amount', 'merchant', 'card', 'last4', 'order_id', 'title', idColumn, 'item_price', 'raw_text'];
    const rows = [];
    for (const t of txns) {
      const base = [t.date, t.amount, t.merchant, t.card, t.last4];
      if (!t.orderIds.length) rows.push([...base, '', '', '', '', 'NO ORDER ID: ' + t.rawText]);
      for (const id of t.orderIds) {
        const o = orders[id] || { items: [], error: 'not fetched' };
        if (!o.items.length) {
          rows.push([...base, id, '', '', '', 'NO ITEMS PARSED' + (o.error ? ' (' + o.error + ')' : '')]);
        }
        for (const it of o.items) rows.push([...base, id, it.title, it.asin, it.price, it.rawText]);
      }
    }
    return toCSV(header, rows);
  }

  const Csv = { csvField, toCSV, transactionsCSV, itemsCSV };
  if (typeof module !== 'undefined' && module.exports) module.exports = Csv;
  else root.AmzCsv = Csv;
})(typeof globalThis !== 'undefined' ? globalThis : this);
