const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const P = require('../parse.js');
const C = require('../csv.js');

function load(name) {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
  return new JSDOM(html).window.document;
}

test('parseTransactions: one row per charge, with date, amount, card, orders', () => {
  const txns = P.parseTransactions(load('transactions.html'));
  const brief = txns.map(t => [t.date, t.amount, t.card, t.last4, t.orderIds.join(',')]);
  assert.deepEqual(brief, [
    ['2026-11-30', '-42.17', 'Prime Visa', '1234', '112-1111111-1111111'],
    // one charge covering two orders
    ['2026-11-30', '-1063.00', 'Mastercard', '9876', '112-2222222-2222222,112-3333333-3333333'],
    // split payment: one order, two charges, kept as two rows
    ['2026-11-25', '-20.00', 'Prime Visa', '1234', '113-4444444-4444444'],
    ['2026-11-25', '-15.50', 'Prime Visa', '1234', '113-4444444-4444444'],
    // refund keeps a positive amount
    ['2026-11-20', '9.99', 'Prime Visa', '1234', '114-5555555-5555555'],
    // digital order id
    ['2026-10-15', '-4.99', 'Visa', '4321', 'D01-6666666-6666666'],
  ]);
});

test('parseTransactions: 2025 layout with date and merchant in each row', () => {
  const txns = P.parseTransactions(load('transactions-2025.html'), { today: '2026-12-02' });
  const brief = txns.map(t => [t.date, t.amount, t.merchant, t.card, t.last4, t.orderIds.join(',')]);
  assert.deepEqual(brief, [
    ['2025-12-09', '-10.36', 'Amazon.com', 'Example Rewards Card', '1234', '114-1000001-2000001'],
    ['2025-12-06', '-10.81', 'Prime Video TVOD', 'Example Rewards Card', '1234', 'D01-1000002-2000002'],
    ['2025-12-06', '-36.76', 'AMZN Mktp US', 'Example Rewards Card', '1234', '114-1000003-2000003'],
    ['2025-12-05', '7.57', 'AMZN Mktp US', 'Other Card', '5678', '114-1000004-2000004'],
  ]);
});

test('parseTransactions: ignores scripts and fills raw_text', () => {
  const txns = P.parseTransactions(load('transactions.html'));
  assert.ok(!txns.some(t => t.orderIds.includes('999-9999999-9999999')));
  assert.match(txns[0].rawText, /AMZN Mktp US/);
  assert.ok(!/\s{2}/.test(txns[0].rawText));
});

test('parseOrderItems: dedupes by ASIN, keeps longest title, prices only when unambiguous', () => {
  const items = P.parseOrderItems(load('order-details.html'));
  const brief = items.map(i => [i.asin, i.title, i.price]);
  assert.deepEqual(brief, [
    ['B0ABCDEF12', 'Stainless Steel Widget, 2-Pack, Extra Durable', '19.99'],
    ['B0XYZ98765', 'Kids\' Water Bottle, "Blue"', '12.49'],
    ['B0SALE0001', 'Notebook Set', '8.00'], // sale + list price: first one
    ['B0MANY0001', 'Gift Bundle', ''], // three amounts: don't guess
    ['B0AMBIG001', 'Pencil Case', ''], // price only at shipment level
    ['B0AMBIG002', 'Eraser 3-Pack', ''],
  ]); // carousel recommendation is skipped
});

test('parseInvoiceItems: reads "N of:" rows from the print invoice', () => {
  const items = P.parseInvoiceItems(load('invoice.html'));
  assert.deepEqual(items.map(i => [i.title, i.price]), [
    ['Stainless Steel Widget, 2-Pack', '19.99'],
    ['2 x Kids\' Water Bottle', '12.49'],
  ]);
});

test('isBlockedPage: spots sign-in and robot-check pages', () => {
  const doc = html => new JSDOM(html).window.document;
  assert.equal(P.isBlockedPage(doc('<form name="signIn"><input id="ap_email"></form>')), true);
  assert.equal(P.isBlockedPage(doc('<p>Enter the characters you see below</p>')), true);
  assert.equal(P.isBlockedPage(load('order-details.html')), false);
});

test('helpers', () => {
  assert.equal(P.parseDate('Paid on December 1, 2026 with Visa'), '2026-12-01');
  assert.equal(P.parseDate('no date here'), null);
  // formats seen (or plausible) on the payments page
  assert.equal(P.parseDate('Dec 09, 2025 · Amazon.com'), '2025-12-09');
  assert.equal(P.parseDate('Sept. 3 2026'), '2026-09-03');
  assert.equal(P.parseDate('28 November 2026'), '2026-11-28');
  assert.equal(P.parseDate('11/28/2026'), '2026-11-28');
  // no year: most recent one that isn't in the future
  assert.equal(P.parseDate('Friday, Nov 28', '2026-12-02'), '2026-11-28');
  assert.equal(P.parseDate('Dec 30', '2026-12-02'), '2025-12-30');
  assert.equal(P.parseDate('Nov 28'), null); // can't tell the year without today
  assert.equal(P.parseDate('Today', '2026-03-01'), '2026-03-01');
  assert.equal(P.parseDate('Yesterday', '2026-03-01'), '2026-02-28');
  assert.equal(P.parseDate("Today's Deals", '2026-03-01'), null);
  assert.equal(P.asinFromHref('/gp/product/B0ABCDEF12/ref=x'), 'B0ABCDEF12');
  assert.equal(P.asinFromHref('/dp/B0ABCDEF12'), 'B0ABCDEF12');
  assert.equal(P.asinFromHref('/dp/B0ABCDEF123'), null);
  assert.deepEqual(P.signedAmountsIn('-$1,234.56 and +$2.00 and $3.00'), ['-1234.56', '2.00']);
});

test('csvField: quoting and formula guard', () => {
  assert.equal(C.csvField('plain'), 'plain');
  assert.equal(C.csvField('a, b'), '"a, b"');
  assert.equal(C.csvField('say "hi"'), '"say ""hi"""');
  assert.equal(C.csvField('line1\nline2'), '"line1\nline2"');
  assert.equal(C.csvField('-42.17'), '-42.17');
  assert.equal(C.csvField('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(C.csvField('-cmd'), "'-cmd");
  assert.equal(C.csvField(null), '');
  assert.equal(C.csvField(3), '3');
});

test('transactionsCSV and itemsCSV', () => {
  const txns = [
    { date: '2026-11-30', amount: '-63.00', merchant: 'Amazon.com', card: 'Visa', last4: '1234',
      orderIds: ['112-1111111-1111111', '112-2222222-2222222'], rawText: 'raw, text' },
  ];
  const orders = {
    '112-1111111-1111111': { items: [{ title: 'Widget', asin: 'B0ABCDEF12', price: '19.99', rawText: 'r1' }], error: '' },
    '112-2222222-2222222': { items: [], error: 'HTTP 500' },
  };
  const t = C.transactionsCSV(txns, orders);
  assert.ok(t.startsWith('﻿date,amount,merchant,card,last4,order_ids,items,item_count,raw_text\r\n'));
  assert.ok(t.includes('2026-11-30,-63.00,Amazon.com,Visa,1234,112-1111111-1111111 | 112-2222222-2222222,Widget (B0ABCDEF12) $19.99,1,"raw, text"\r\n'));

  const lines = C.itemsCSV(txns, orders).replace('﻿', '').trim().split('\r\n');
  assert.deepEqual(lines, [
    'date,amount,merchant,card,last4,order_id,title,asin,item_price,raw_text',
    '2026-11-30,-63.00,Amazon.com,Visa,1234,112-1111111-1111111,Widget,B0ABCDEF12,19.99,r1',
    '2026-11-30,-63.00,Amazon.com,Visa,1234,112-2222222-2222222,,,,NO ITEMS PARSED (HTTP 500)',
  ]);
});
