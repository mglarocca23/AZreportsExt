const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const T = require('../target-parse.js');
const C = require('../csv.js');

function load(name) {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
  return new JSDOM(html).window.document;
}

test('parseOrderList: one row per order, online and in-store, skips carousels', () => {
  const rows = T.parseOrderList(load('target-orders.html'), { today: '2026-12-28' });
  const brief = rows.map(r => [r.orderId, r.kind, r.date, r.total, r.status, r.href]);
  assert.deepEqual(brief, [
    ['912000000000001', 'Online', '2026-12-20', '45.67', '', '/orders/912000000000001'],
    ['1234-5678-0000-0002', 'In store', '2026-12-14', '12.30', '', '/orders/stores/1234-5678-0000-0002'],
    ['912000000000003', 'Online', '2026-11-02', '0.00', 'Canceled', '/orders/912000000000003'],
  ]);
});

test('parseOrderDetail: items with qty and unambiguous prices, card, total, date', () => {
  const d = T.parseOrderDetail(load('target-order-detail.html'), { today: '2026-12-28' });
  assert.deepEqual(d.items.map(i => [i.asin, i.title, i.price]), [
    ['12345678', "2 x Kids' Water Bottle 16oz - Blue - Brand", '9.99'],
    ['87654321', 'Spiral Notebook', '3.49'], // sale + was price: first one
    ['11112222', 'Gift Set', ''], // three amounts: don't guess
  ]); // "You may also like" is skipped
  assert.equal(d.card, 'Target Circle Card');
  assert.equal(d.last4, '4321');
  assert.equal(d.total, '35.67'); // not the Subtotal
  assert.equal(d.date, '2026-12-20');
});

test('isSignInPage', () => {
  const doc = html => new JSDOM(html).window.document;
  assert.equal(T.isSignInPage(doc('<form><input type="email"><input type="password"></form>')), true);
  assert.equal(T.isSignInPage(load('target-order-detail.html')), false);
});

test('itemsCSV names the id column for Target', () => {
  const txns = [{ date: '2026-12-20', amount: '-35.67', merchant: 'Target', card: 'Target Circle Card',
    last4: '4321', orderIds: ['912000000000001'], rawText: 'r' }];
  const orders = { '912000000000001': { items: [{ asin: '12345678', title: 'Bottle', price: '9.99', rawText: 'x' }] } };
  const lines = C.itemsCSV(txns, orders, { idColumn: 'tcin' }).replace('\uFEFF', '').trim().split('\r\n');
  assert.equal(lines[0], 'date,amount,merchant,card,last4,order_id,title,tcin,item_price,raw_text');
  assert.equal(lines[1], '2026-12-20,-35.67,Target,Target Circle Card,4321,912000000000001,Bottle,12345678,9.99,x');
});
