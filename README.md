# Amazon Transactions Export

A tiny Chrome / Dia extension (Manifest V3, plain JS, no build step, no backend) that exports your
Amazon.com payment transactions with the items in each order, so you can match them to categories
in Simplifi (or any budgeting app).

## What you get

Two CSV files:

| File | One row per | Columns |
|---|---|---|
| `amazon-transactions-YYYY-MM-DD.csv` | charge or refund | date, amount, merchant, card, last4, order_ids, items, item_count, raw_text |
| `amazon-items-YYYY-MM-DD.csv` | item | date, amount, merchant, card, last4, order_id, title, asin, item_price, raw_text |

- **Paste into Simplifi notes:** use the `items` column from `transactions.csv`. Items are joined with ` | `, e.g. `Steel Widget (B0ABCDEF12) $19.99 | Water Bottle (B0XYZ98765) $12.49`.
- **Split a transaction across categories:** use `items.csv`.
- **Amounts:** charges are negative and refunds are positive.
- **raw_text:** the text the parser saw, so you can spot misses quickly. A row reading `NO ITEMS PARSED` means the order's page didn't yield any items.
- **Item prices:** filled in only when the page makes them unambiguous, otherwise left blank. Nothing is guessed.
- **Split payments and combined charges:** an order paid with several charges appears on each of those charge rows. A charge covering several orders lists every order ID.

## Install

### Chrome

1. Download or clone this repo.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select this folder (the one with `manifest.json`).

### Dia

Dia is built on Chromium and runs Chrome extensions, so the steps are the same:

1. Open `chrome://extensions` in Dia. If that address doesn't open, use Dia's Settings → Extensions.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.

The extension uses no `chrome.*` APIs, so it behaves the same in both browsers.

## Use

1. Sign in to Amazon and open **Your Payments → Transactions**:
   <https://www.amazon.com/cpe/yourpayments/transactions>
2. A small **Export transactions** panel appears in the bottom-right corner.
3. Set **Days back** (default 90). The panel shows the date that goes back to.
4. **Scroll down the transaction list until you see that date.** Amazon only adds older transactions as you scroll. The extension also scrolls for you, but scrolling first is the most reliable.
5. Click **Export CSV** and leave the tab open. The extension pages back through your transactions, then visits each order one at a time with short pauses, so a few hundred orders take a few minutes.
6. Two CSV files download. If the browser asks whether this site may *download multiple files*, click **Allow**.

If Amazon asks you to sign in again or shows a robot check, the export stops with a message. Complete the check in the tab, reload, and press Export again.

## Privacy

- **Hosts:** the content script runs only on `https://www.amazon.com/cpe/yourpayments/*`. It requests only relative `www.amazon.com` pages (order details, digital order summary, print invoice).
- **Permissions:** none. No background worker, storage, cookies or downloads permission.
- **Nothing leaves your browser:** no analytics, telemetry, remote logging or payment code. Data stays in page memory and goes straight to a local CSV download.
- **Resume record:** a short-lived note sits in the tab's own `sessionStorage`, used only if "Next page" reloads the whole page mid-export. It is removed when the export finishes or fails.

## How it works

| File | Role |
|---|---|
| `manifest.json` | One content script, nothing else. |
| `parse.js` | Pure, text-based parsers: a DOM in, plain data out. |
| `csv.js` | CSV escaping and the two CSV builders. |
| `content.js` | The panel, pagination, polite sequential fetches and the download. |

### `parse.js`

Amazon has no stable selectors, so parsing is by text:

- **Transactions:** text nodes are walked in order, and the latest date heading (`November 30, 2026`) applies to the rows after it.
  - Each order number (`112-1234567-1234567`) is climbed to the smallest element containing a `-$`/`+$` amount.
  - That element is widened while its parent still holds only one order and no extra amounts. The amount check keeps the two charges of a split payment apart.
- **Order items:** these are product links (`/dp/…` or `/gp/product/…` with a 10-character ASIN), deduped by ASIN with the longest title kept.
  - A price is taken only from an ancestor that holds just that one item and at most two dollar amounts.
  - Recommendation carousels are skipped.
- **Fallbacks:** digital orders (`D01-…`) also try the digital order summary page. When neither page yields items, the print invoice (`/gp/css/summary/print.html`) is used.

### `content.js`

- **Lazy loading:** before reading a page, it scrolls the list (and any inner scrolling box) to the bottom, or clicks a "See more" button. It repeats this until it reaches the cutoff date or nothing new loads twice in a row.
- **Next page:** the first input, button or link whose name, value or text matches `NextPage` or starts with `Next`.
- **Waiting:** after each click it polls up to 15 s for the page to change. If the click reloads the whole page, the export resumes on load.
- **Stopping:** pagination ends when a page's oldest date is before the cutoff, or when there is no Next button.
- **Order requests:** one at a time, about 0.5–1 s apart.

## Development

```bash
npm install   # dev-only: jsdom for tests; nothing from node_modules ships in the extension
npm test      # node --test against synthetic fixtures in test/fixtures/
```

After editing, click the reload icon on the extension card in `chrome://extensions` and refresh the Amazon tab.

### When parsing breaks (Amazon changes its HTML often)

1. Open the page that went wrong: the transactions page or an order's details page.
2. Save it with **File → Save Page As… → Webpage, HTML Only**.
3. **Scrub it before sharing or committing.** Replace your name, address, card digits and order numbers with fake ones.
4. Put it in `test/fixtures/` and add a test in `test/parse.test.js` that shows the miss, then fix `parse.js`.

The fixtures in this repo are synthetic. They mimic Amazon's markup and contain no real data.

## Credits

Parsing ideas came from [azad](https://github.com/philipmulcahy/azad), the full-featured Amazon order history reporter. No code was copied, and this extension leaves out azad's usage ping and payment code.
