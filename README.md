# PlainInvoice

A no-account PDF invoice generator for freelancers and small businesses. Static frontend plus a
small Cloudflare Worker API that verifies Payhip license keys and builds the license-gated,
watermark-free PDF.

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
  index.js         API: /api/config, /api/license, /api/pdf, /api/stats, /api/health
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
- `/api/config` reports `paymentsEnabled: false` until a Payhip product key is configured; the modal
  then links to the Payhip store instead of a working direct checkout.
- `/api/pdf` returns `402 license_required` without a valid license key.

## Going live with payments (all through Payhip)

Payhip owns the checkout and the money. This app only links to it and then verifies the license keys
Payhip issues.

1. In Payhip, create a product **PlainInvoice Pro** priced at €19 (one-time, digital download; the
   download file can be a short PDF telling the buyer that the key unlocks the web app).
2. On that product, open **Advanced Options** and tick **Generate unique license keys for each sale**.
   Payhip then shows a **product secret key** next to the checkbox — copy it.
3. Copy the product link, e.g. `https://payhip.com/b/AbC12`.
4. Set these Worker variables in Sites → Secrets (never in the repository):
   - `PAYHIP_PRODUCT_LINK` — the product link or just its key (`AbC12`)
   - `PAYHIP_PRODUCT_SECRET` — the product secret key from step 2
   - `ADMIN_TOKEN` — optional, only for `/api/stats`
5. Deploy so the variables attach. `/api/config` should then report `paymentsEnabled: true`,
   `licenseVerification: true` and a `checkoutUrl` of the form `https://payhip.com/buy?link=AbC12`.
6. Buy the product once yourself, paste the emailed key into the editor and confirm the PDF comes back
   without the footer line.

Refunds and manual key disablement are respected automatically: Payhip disables the key, and this app
re-checks every key at most once a day (results cached in D1, table `payhip_keys`).

The advertised price lives in `PRICE` in `worker/index.js` and in the landing page copy; the amount
actually charged is the one set on the Payhip product, so keep the two in sync.

## Legal / tax reality (Netherlands, individual)

- Selling a digital product regularly to people outside friends and family makes you a business in
  the eyes of the KVK; registration is a one-time fee (€85.15 in 2026). This is a decision only the
  owner can make.
- Under €20,000 revenue per year you can usually use the KOR (VAT exemption, no VAT charged, no VAT
  returns). Above the €10,000 EU cross-border threshold, consumer sales to other EU countries need
  the buyer's country VAT rate, reported through the OSS portal.
- Digital content delivered immediately is only excluded from the EU 14-day withdrawal right if the
  buyer expressly consents at checkout. Add that consent text to the Payhip product description or
  checkout settings, or accept 14-day refunds.
- Payhip acts as merchant of record for VAT in many setups; confirm in Payhip which party reports the
  VAT before relying on it.
- Fill in every `[bracketed]` field in `public/legal.html` before the shop is public.

None of the above is legal or tax advice; confirm with the Belastingdienst or an accountant.
