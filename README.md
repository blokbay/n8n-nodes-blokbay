# n8n-nodes-blokbay

> **Decentralized crypto payment gateway** by [Blokbay](https://blokbay.com/crypto-payment-gateway): non-custodial, each payment is settled on the blockchain and goes straight to your own wallet, never to a Blokbay wallet. The 1% fee is withheld in the same transaction.

n8n crypto invoice nodes by [Blokbay](https://blokbay.com) for [n8n](https://n8n.io): create B2B stablecoin invoices that your customers pay in USDC or USDT, put the invoice payment link in your own invoices and register the payment in your accounting app when Blokbay sends the signed `invoice.paid` webhook. Accept crypto payments on Ethereum, Solana, Base, Polygon, Arbitrum or BNB Chain and automate payment reminders and accounts receivable.

The funds go straight to your wallet: Blokbay is non-custodial and never holds them.

- **Blokbay** node: Invoice (Create, Get, Get by External Reference, Void) and Payment (Create, Get).
- **Blokbay Trigger** node: starts a workflow on `invoice.paid`, `invoice.voided`, `invoice.overdue`, `payment.paid` or `payment.expired`. It checks the `Blokbay-Signature` header on the raw body and, by default, reads the invoice again from the API before the workflow runs.
- Ready-made workflows for **Invoice Ninja**, **QuickBooks Online**, **Xero** and a generic **Webhook to Blokbay invoice** in [`workflows/`](https://github.com/blokbay/n8n-nodes-blokbay/tree/main/workflows).

API reference: <https://blokbay.com/docs/api#invoices>

## Installation

**n8n (self-hosted or Cloud with community nodes):** Settings > Community Nodes > Install, enter `n8n-nodes-blokbay`, confirm.

**Manual install (self-hosted, for example with queue mode):**

```bash
cd ~/.n8n/nodes
npm install n8n-nodes-blokbay
# restart n8n
```

Tested with n8n 2.49.7 on Node.js 24. The package has no runtime dependencies.

## Credentials: Blokbay API

| Field | Value |
| --- | --- |
| API URL | `https://blokbay.com` (change it only to test against another server) |
| Secret Key | your `sk_live_...` key from the Blokbay settings, API section |
| Webhook Signing Secret | your `whsec_...` secret, same section (needed by Blokbay Trigger) |

The credential test calls `GET /api/v1/invoices?limit=1`. The key is sent only from the n8n server, as `Authorization: Bearer sk_live_...`.

## Blokbay node

### Invoice: Create

Creates and issues an invoice and returns it with its payment link (`url`, `https://blokbay.com/i/...`) and `pdf_url`.

- Customer name and email (required), address and tax ID.
- Currency: USD, EUR, GBP, CHF, JPY, CAD, AUD, SGD, HKD or AED.
- Lines: enter them in the node, or pass a JSON array (`description`, `quantity`, `unit_price`, `tax_rate`), 1 to 50 lines. Prices are formatted with the decimals of the currency (none for JPY).
- Issue date, due date or due in days, number, series, external reference, notes, language of the invoice page (16 languages), accepted coins.
- **Send Email From Blokbay** is off by default: your accounting app sends the invoice with the link.
- **Idempotency Key**: the same key always returns the same invoice, so a retried workflow never creates a second one.
- **Retry Without Number on Conflict** (on by default): if the number is already used on Blokbay, the invoice is created with the next Blokbay number.
- **Strip Web Addresses** (on by default): web addresses and domain names are removed from names, lines and notes, because the API refuses them.

To get exactly the total of your accounting app, send each line with its net amount and `tax_rate` 0, plus one "Taxes" line with the total tax. The templates do this for you.

### Invoice: Get, Get by External Reference, Void

- **Get**: reads an invoice by its `inv_...` ID.
- **Get by External Reference**: finds the invoices created with an `external_ref` (for example `invoiceninja:123`). If nothing is found the node returns no item: turn on *Always Output Data* in the node settings if the workflow must go on.
- **Void**: cancels an open invoice and its payment link.

### Payment: Create, Get

Creates a payment page for an amount (`amount`, `currency`, `reference`, `description`, `customer_email`, success and cancel URLs, idempotency key) and reads it again by its `gp_...` ID.

## Blokbay Trigger node

1. Add **Blokbay Trigger**, pick the events (default `invoice.paid`) and the Blokbay API credential with the webhook signing secret.
2. Activate the workflow and copy the **Production URL** of the node into **Webhook URL** in the Blokbay settings (API section). The URL must be public HTTPS.

What the node does with each request:

- Checks `Blokbay-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` with the signing secret, in constant time, with 5 minutes of tolerance. A missing, wrong or old signature gets `401` and the workflow does not run.
- Answers `200` to `ping` and to events you did not select, without running the workflow.
- **Read Again From the API** (on by default): the workflow gets the invoice (or payment) read again with `GET /api/v1/invoices/<id>`, never the webhook body. If the API cannot be reached it answers `503`, so Blokbay delivers the event again later.
- **Ignore Repeated Events** (on by default): the same event delivered twice runs the workflow once (production URL).

Output item:

```json
{
  "event_id": "evt_...",
  "event_type": "invoice.paid",
  "event_created": 1795679412,
  "account": "pk_live_...",
  "verified": true,
  "refetched": true,
  "invoice": { "id": "inv_...", "status": "paid", "total": "486.00", "currency": "EUR", "payment": { "network": "Polygon", "coin": "USDC", "tx": "0x..." } }
}
```

Register the payment in your app only when `invoice.status` is `paid`, and check in your app that the invoice is still open: the templates do both, so a payment is never registered twice.

## Workflow templates

Import a file from `workflows/` (Workflows > Import from File, or paste the JSON on the canvas), open the **Settings** nodes, choose the credentials, then activate. Each file has two parts: the new invoice gets a Blokbay invoice and the link, and the signed `invoice.paid` registers the payment.

| File | New invoice | Payment link goes to | `invoice.paid` does |
| --- | --- | --- | --- |
| `blokbay-invoice-ninja.json` | Invoice Ninja Trigger, *Invoice Created* (API v5) | public notes of the invoice (invoice, PDF, email, client portal) | Invoice Ninja payment on the invoice, only while it has a balance; `invoice.voided` removes the link |
| `blokbay-quickbooks-online.json` | every 10 minutes, open invoices changed in the last 2 hours | invoice message (CustomerMemo) | QuickBooks payment linked to the invoice (HTTP Request with the QuickBooks credential), only while it has a balance |
| `blokbay-xero.json` | every 10 minutes, approved sales invoices with an amount due | `Url` and, when empty, `Reference` of the invoice | Xero payment on the invoice to the bank account code you set (HTTP Request with the Xero credential), only while it has an amount due |
| `blokbay-webhook-to-invoice.json` | your own app POSTs JSON to a Webhook node | the answer of the webhook (`id`, `url`, `pdf_url`) | an empty step where you update your app |

How the pieces connect:

- The Blokbay invoice gets `external_ref` = `<app>:<invoice id>` (for example `quickbooks:130`) and the same value as idempotency key: one Blokbay invoice per invoice of your app, even if the workflow runs again.
- The lines keep the net amount of each line and the tax goes in a "Taxes" line, so the Blokbay total is the same as your invoice to the cent. If the lines do not add up (invoice level discount, surcharges, prices with tax included) one line with the net total is sent instead.
- The paid part reads `external_ref` to find the invoice in your app, reads it again and registers the payment only if it is still open.
- Invoice Ninja: set your Invoice Ninja URL and the currency of your company in **Settings**. QuickBooks: set the API host (production or sandbox) and your company ID (Realm ID). Xero: set the tenant ID, pick the organisation in the Xero nodes and set the code of the bank account that receives the payments.
- Only the currencies accepted by Blokbay are used; other invoices are skipped.

## Test mode

In the Blokbay dashboard ([Payments on your site](https://blokbay.com/dashboard/gateway)) turn on Test mode. It is off by default and turns off on its own after 24 hours. While it is on, the payments your site creates are test payments: the payment page says TEST, shows no address or QR code and has a "Simulate payment" button, which sends your site the usual payment.paid webhook with "test": true. No money moves and no fee is charged.

Warning: while test mode is on, real orders on your site can also be marked as paid without any payment. Turn it off before you go back to real sales.

Test mode covers the payments created with your API keys and payment links; Split payments and invoices stay real payments.

A real payment of 1 USD with USDC on Polygon or Base also stays available, for a few cents of network fee.

## Development

```bash
npm install
npm run lint
npm run build
npm pack
```

`npm run dev` starts a local n8n with the nodes loaded.

## License

[MIT](LICENSE.md)

Keywords: n8n crypto invoice, n8n stablecoin, crypto invoice, stablecoin invoice, USDC invoice, USDT invoice, invoice payment link, accept crypto, B2B crypto payments, non-custodial, Web3 invoicing, blockchain invoice, accounts receivable, payment reminders, international payments.
