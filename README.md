# PlainInvoice

A no-account PDF invoice generator for freelancers and small businesses: a static frontend plus a
small Cloudflare Worker that handles PayPal checkout and the license-gated, watermark-free PDF.

- Live preview: https://plaininvoice-tp1plm-preview.freebuff.site/
- Landing page at `/`, editor at `/app`, legal notice at `/legal`

## Layout

```
public/
  index.html    landing page (pricing, comparison, FAQ, JSON-LD)
  app.html      the invoice editor
  app.js        form binding, live preview, free PDF export, PayPal checkout UI
  pdf.js        dependency-free PDF writer + invoice layout (source of truth; tested by tools/test.mjs)
  styles.css    shared design system
  legal.html    legal notice / terms / privacy (contains [placeholders] to fill in)
  robots.txt, sitemap.xml
worker/
  index.js      API: /api/config, /api/checkout, /api/checkout/capture,
                /api/license, /api/pdf, /api/stats, /api/health
deploy.json     manifest for the Sites deployer
 tools/test.mjs Node test suite
docs/marketing.md
```

## Before deploying to the Workers runtime

The Worker imports `./pdf.js`, so the deployment needs that module next to the worker entry:

```
cp public/pdf.js worker/pdf.js
```

(Modules whose path starts with `..` are rejected by the uploader, so the copy is intentional. Keep
`public/pdf.js` as the single source of truth and regenerate before each deploy.)

## Tests

```
node tools/test.mjs      # totals, PDF structure, pagination, WinAnsi encoding, worker routes
node --check worker/index.js
```

## Behaviour without configuration

- Editor, live preview and the free (footer-line) PDF work with no backend at all.
- `/api/config` reports `paymentsEnabled: false` until PayPal credentials exist, and the checkout
  modal says so instead of showing a button that cannot work.
- `/api/pdf` returns `402 license_required` without a valid key in D1.

## Turning payments on (owner's own accounts, not automated by the agent)

1. PayPal **Business** account, verified. Create a REST app at
   <https://developer.paypal.com/dashboard/applications>.
2. Set Worker secrets `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_ENV=live`
   (use `sandbox` first and pay with a sandbox buyer).
3. Optionally set `ADMIN_TOKEN` for `/api/stats`.
4. Redeploy so secrets attach, then run one real €19 payment and confirm the returned key produces a
   watermark-free PDF.

No money can be received until step 1 is done. The price lives in `PRICE` at the top of
`worker/index.js`.

## Legal and tax reality (Netherlands, individual)

- Selling a digital product regularly makes you a business in the eyes of the KVK; registration is a
  one-time fee (€85.15 in 2026). Only the owner can decide on that.
- Under €20,000 revenue per year the KOR usually applies (no VAT charged, no VAT returns). Above the
  €10,000 EU cross-border threshold, consumer sales to other EU countries need the buyer's country
  VAT rate, reported through OSS.
- Immediate digital delivery is only excluded from the 14-day EU withdrawal right with an explicit
  consent step at checkout. That step is **not** implemented; PayPal does not collect it.
- Fill in every `[bracketed]` field in `public/legal.html` before the shop is public.

Not legal or tax advice; confirm with the Belastingdienst or an accountant.
