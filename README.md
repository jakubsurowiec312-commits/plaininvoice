# PlainInvoice

A no-account PDF invoice generator for freelancers and small businesses. Static frontend plus a
small Cloudflare Worker API that handles PayPal checkout and the license-gated, watermark-free PDF.

## What is in here

```
public/            static assets served to the browser
  index.html       landing page (SEO, pricing, FAQ, JSON-LD)
  app.html         the invoice editor
  app.js           editor logic, live preview, free PDF export, checkout UI
  pdf.js           dependency-free PDF writer + invoice layout (single source of truth:
                   the browser imports it, and the worker is deployed with it as ./pdf.js)
  styles.css       shared design system for both pages
  legal.html       legal notice / terms / privacy (contains placeholders to fill in)
  robots.txt, sitemap.xml
worker/
  index.js         API: /api/config, /api/checkout, /api/checkout/capture,
                   /api/license, /api/pdf, /api/stats, /api/health
  pdf.js           generated copy of public/pdf.js, deployed alongside the worker
                   (keep the two identical: cp public/pdf.js worker/pdf.js)
deploy.json        manifest consumed by sites_deploy
tools/test.mjs     Node test suite for the PDF engine and worker routes
docs/              marketing plan and operating notes
```

## Run the tests

```
node tools/test.mjs        # totals, PDF structure, pagination, encoding, worker routes
node --check worker/index.js
```

## Local behaviour without configuration

- The editor, live preview and the free (footer-line) PDF work with no backend at all.
- `/api/config` reports `paymentsEnabled: false` until PayPal credentials exist, and the checkout
  modal says so instead of showing a button that cannot work.
- `/api/pdf` returns `402 license_required` without a valid key stored in D1.

## Going live with payments (requires the owner's own accounts)

1. Create a PayPal **Business** account (individual sellers can register; PayPal asks for identity
   and bank verification). Take the REST app's client ID and secret from
   <https://developer.paypal.com/dashboard/applications>.
2. Store them as Worker secrets through the Sites panel or `sites_set_secret`:
   `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, and `PAYPAL_ENV=live`
   (use `sandbox` first, and test with a PayPal sandbox buyer account).
3. Set `ADMIN_TOKEN` to a long random string if you want `/api/stats`.
4. Deploy again so the secrets are attached, then run one real EUR 19 payment end to end and confirm
   that the returned key produces a watermark-free PDF.

Nothing is charged and no money can be received until step 1 is done. The price is defined once, in
`PRICE` at the top of `worker/index.js`.

## Legal / tax reality (Netherlands, individual)

- Selling a digital product regularly to people outside friends and family makes you a business in
  the eyes of the KVK; registration is a one-time fee (EUR 85.15 in 2026). This is a decision only the
  owner can make.
- Under EUR 20,000 revenue per year you can usually use the KOR (VAT exemption, no VAT charged, no VAT
  returns). Above the EUR 10,000 EU cross-border threshold, consumer sales to other EU countries need
  the buyer's country VAT rate, reported through the OSS portal.
- Digital content delivered immediately is only excluded from the EU 14-day withdrawal right if the
  buyer expressly consents at checkout. That consent step is **not** implemented here; PayPal's
  checkout does not collect it. Fix before selling at scale, or accept 14-day refunds.
- Fill in every `[bracketed]` field in `public/legal.html` before the shop is public.

None of the above is legal or tax advice; confirm with the Belastingdienst or an accountant.
