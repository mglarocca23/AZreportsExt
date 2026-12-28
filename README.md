# Order Export (Amazon + Target)

A tiny Chrome / Dia extension (Manifest V3, plain JS, no build step, no backend) that exports your
Amazon.com payment transactions and Target.com orders with the items in each, so you can match them
to categories in Simplifi (or any budgeting app).

## What you get

Two CSV files per store:

| File | One row per | Columns |
|---|---|---|
| `amazon-transactions-YYYY-MM-DD.csv` | charge or refund | date, amount, merchant, card, last4, order_ids, items, item_count, raw_text |
| `amazon-items-YYYY-MM-DD.csv` | item | date, amount, merchant, card, last4, order_id, title, asin, item_price, raw_text |
| `target-transactions-YYYY-MM-DD.csv` | order | date, amount, merchant, card, last4, order_ids, items, item_count, raw_text |
| `target-items-YYYY-MM-DD.csv` | item | date, amount, merchant, card, last4, order_id, title, tcin, item_price, raw_text |

- **Paste into Simplifi notes:** use the `items` column from the transactions file. Items are joined with ` | `, e.g. `Steel Widget (B0ABCDEF12) $19.99 | Water Bottle (B0XYZ98765) $12.49`.
- **Split a transaction across categories:** use the items file.
- **Amounts:** charges are negative and refunds are positive.
- **raw_text:** the text the parser saw, so you can spot misses quickly. A row reading `NO ITEMS PARSED` means the order's page didn't yield any items.
- **Item prices:** filled in only when the page makes them unambiguous, otherwise left blank. Nothing is guessed. A quantity over 1 shows as `2 x Title`.
- **Amazon split payments and combined charges:** an order paid with several charges appears on each of those charge rows. A charge covering several orders lists every order ID.
- **Target is one row per order** (the order total). If Target charged your card in parts, for example per shipment, the bank lines won't match one-to-one. Canceled orders show `0.00` with `[Canceled]` in raw_text.

## Install

### Chrome

1. Download or clone this repo.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select this folder (the one with `manifest.json`).
5. Optional: pin it from the puzzle-piece menu so its icon stays in the toolbar.

### Dia

Dia is built on Chromium and runs Chrome extensions, so the steps are the same:

1. Open `chrome://extensions` in Dia. If that address doesn't open, use Dia's Settings → Extensions.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.

The extension uses no `chrome.*` APIs, so it behaves the same in both browsers.

### Updating

`git pull` (or download the ZIP again), click the reload arrow on the extension's card in `chrome://extensions`, then refresh any open Amazon or Target tab.

## Use

Click the extension icon for quick links to **Amazon transactions** and **Target orders**. Each opens in a new tab with an **Export** panel in the bottom-right corner.

### Amazon

1. Sign in and open <https://www.amazon.com/cpe/yourpayments/transactions>.
2. Set **Days back** (default 90). The panel shows the date that goes back to.
3. **Scroll down the transaction list until you see that date.** Amazon only adds older transactions as you scroll. The extension also scrolls for you, but scrolling first is the most reliable.
4. Click **Export CSV** and leave the tab open. It pages back through your transactions, then visits each order one at a time with short pauses, so a few hundred orders take a few minutes.
5. Two CSV files download. If the browser asks whether this site may *download multiple files*, click **Allow**.

If Amazon asks you to sign in again or shows a robot check, the export stops with a message. Complete the check in the tab, reload, and press Export again.

### Target

1. Sign in and open <https://www.target.com/orders>. If the panel doesn't appear, reload the page.
2. Set **Days back**, then scroll down (or press **Load more**) until you reach the date the panel shows.
3. If Target shows online and in-store orders on separate tabs, run the export once on each tab.
4. Click **Export CSV** and leave the tab open. Each order is opened in the background one at a time, which takes a few seconds per order.

## Privacy

- **Hosts:** the content scripts run only on `https://www.amazon.com/cpe/yourpayments/*` and `https://www.target.com/orders*`. They request only same-site pages: Amazon order details, digital order summary and print invoice, and Target order details.
- **Permissions:** none. No background worker, storage, cookies or downloads permission. The toolbar popup is two plain links.
- **Nothing leaves your browser:** no analytics, telemetry, remote logging or payment code. Data stays in page memory and goes straight to a local CSV download.
- **Resume record (Amazon only):** a short-lived note sits in the tab's own `sessionStorage`, used only if "Next page" reloads the whole page mid-export. It is removed when the export finishes or fails.

## How it works

| File | Role |
|---|---|
| `manifest.json` | Two content scripts and a popup, no permissions. |
| `popup.html` | The toolbar popup: links to the two pages. |
| `shared.js` | The panel, lazy-load scrolling, waiting for the page, downloads. |
| `parse.js` / `target-parse.js` | Pure, text-based parsers: a DOM in, plain data out. |
| `csv.js` | CSV escaping and the two CSV builders. |
| `content.js` / `target-content.js` | Each store's flow: find the rows, visit each order politely, download. |

### Amazon parsing

Amazon has no stable selectors, so parsing is by text:

- **Transactions:** each row's own date (`Dec 09, 2025 · Amazon.com`) is used, or else the latest date heading above it.
  - Each order number (`112-1234567-1234567`) is climbed to the smallest element containing a `-$`/`+$` amount.
  - That element is widened while its parent still holds only one order and no extra amounts. The amount check keeps the two charges of a split payment apart.
- **Order items:** these are product links (`/dp/…` or `/gp/product/…` with a 10-character ASIN), deduped by ASIN with the longest title kept.
  - A price is taken only from an ancestor that holds just that one item and at most two dollar amounts.
  - Recommendation carousels are skipped.
- **Fallbacks:** digital orders (`D01-…`) also try the digital order summary page. When neither page yields items, the print invoice (`/gp/css/summary/print.html`) is used.
- **Paging:** the list is scrolled (or "See more" clicked) until it reaches the cutoff date. Then it presses Next, and the export resumes if Next reloads the page.

### Target parsing

- **Orders list:** links to `/orders/<id>` (or `/orders/stores/<id>` for in-store receipts) are each climbed to the smallest card with a `$` amount. That card gives the date, total (the "Total" amount if labelled) and status.
- **Order details:** product links (`/p/…/-/A-<TCIN>`) give the items. Price uses the same rule as Amazon (one item, at most two amounts), and quantity comes from a `Qty` label. The card comes from the payment section, and the total is the last "Total" on the page (not the subtotal).
- **Loading details:** Target builds its pages with JavaScript, so a plain fetch often returns an empty shell. The extension tries a fetch first. If that has no items, it loads the order in a hidden, sandboxed frame on target.com, lets Target's own scripts fill it in, and reads it. The sandbox stops the frame from navigating your tab.
- **Requests:** one order at a time, about 0.5–1 s apart.

## Development

```bash
npm install   # dev-only: jsdom for tests; nothing from node_modules ships in the extension
npm test      # node --test against synthetic fixtures in test/fixtures/
```

After editing, click the reload icon on the extension card in `chrome://extensions` and refresh the store tab.

### When parsing breaks (sites change their HTML often)

1. Open the page that went wrong: a list page or an order's details page.
2. Save it with **File → Save Page As… → Webpage, HTML Only**. For Target, the saved file only contains what had rendered, so wait for the page to finish loading first.
3. **Scrub it before sharing or committing.** Replace your name, address, card digits and order numbers with fake ones.
4. Put it in `test/fixtures/` and add a test (`test/parse.test.js` or `test/target.test.js`) that shows the miss, then fix the parser.

The fixtures in this repo are synthetic and contain no real data. The Target ones are an educated guess at Target's layout and need checking against the real pages.

## Credits

Amazon parsing ideas came from [azad](https://github.com/philipmulcahy/azad), the full-featured Amazon order history reporter. No code was copied, and this extension leaves out azad's usage ping and payment code.
