import assert from 'node:assert/strict';
import { buildInvoicePdf, computeTotals, money } from '../worker/pdf.js';
import worker from '../worker/index.js';

const sample = {
  seller: {
    name: 'Studio Jansen',
    address: 'Kerkstraat 12',
    city: '1017 AB Amsterdam',
    country: 'Netherlands',
    email: 'hello@studiojansen.nl',
    vat: 'NL002345678B01',
    kvk: '12345678',
    iban: 'NL91ABNA0417164300',
    bic: 'ABNANL2A',
  },
  client: { name: 'Acme B.V.', address: 'Industrieweg 5', city: '3011 AB Rotterdam', country: 'Netherlands', vat: 'NL009876543B01' },
  meta: {
    number: 'INV-2026-014',
    date: '2026-11-29',
    dueDate: '2026-12-13',
    terms: 'Net 14',
    reference: 'Project 42',
    currency: 'EUR',
    notes: 'Thank you for your business. Payment within 14 days.',
    vatNote: '',
  },
  items: [
    { description: 'Brand identity — 12 hours', qty: 12, unitPrice: 80, vatRate: 21 },
    { description: 'Landing page build', qty: 1, unitPrice: 1250, vatRate: 21 },
  ],
};

const text = (bytes) => Buffer.from(bytes).toString('latin1');

// --- totals -------------------------------------------------------------
const totals = computeTotals(sample);
assert.equal(totals.subtotal, 2210);
assert.equal(totals.vatTotal, 464.1);
assert.equal(totals.total, 2674.1, 'total incl. VAT');

const reverse = computeTotals({ ...sample, items: sample.items.map((i) => ({ ...i, vatRate: null })) });
assert.equal(reverse.vatTotal, 0);
assert.equal(reverse.total, 2210);

const mixed = computeTotals({
  ...sample,
  items: [
    { description: 'A', qty: 1, unitPrice: 100, vatRate: 21 },
    { description: 'B', qty: 1, unitPrice: 100, vatRate: 9 },
    { description: 'C', qty: 1, unitPrice: 100, vatRate: null },
  ],
});
assert.equal(mixed.vatLines.length, 3);
assert.equal(mixed.vatTotal, 30);
assert.equal(mixed.total, 330);

assert.equal(money(1234.5, 'EUR'), '\u20ac1,234.50');

// --- single page PDF ----------------------------------------------------
const pdf = buildInvoicePdf(sample, { watermark: false });
const pdfText = text(pdf);
assert.ok(pdfText.startsWith('%PDF-1.4'), 'PDF header');
assert.ok(pdfText.trimEnd().endsWith('%%EOF'), 'PDF trailer');
assert.ok(pdfText.includes('/Type /Catalog'));
assert.ok(pdfText.includes('/BaseFont /Helvetica'));
assert.ok(pdfText.includes('INV-2026-014'));
assert.ok(pdfText.includes('Acme'), 'client name present');
assert.ok(!pdfText.includes('FREE VERSION'), 'no watermark on paid pdf');

// xref offsets must point at real object headers
const startxref = Number(pdfText.match(/startxref\n(\d+)/)[1]);
assert.ok(pdfText.slice(startxref, startxref + 4) === 'xref', 'startxref points to xref');
const xrefBody = pdfText.slice(startxref);
const entries = [...xrefBody.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
assert.equal(entries.length, 6, 'one xref entry per object (catalog, pages, 2 fonts, page, content)');
for (const offset of entries) {
  assert.ok(/^\d+ 0 obj/.test(pdfText.slice(offset, offset + 20)), `object header at ${offset}`);
}
assert.ok(pdfText.includes('/Count 1'), 'single page');

// --- watermark ----------------------------------------------------------
const free = text(buildInvoicePdf(sample, { watermark: true }));
assert.ok(free.includes('FREE VERSION'), 'watermark present on free pdf');

// --- pagination ---------------------------------------------------------
const many = {
  ...sample,
  items: Array.from({ length: 46 }, (_, i) => ({ description: `Line item ${i + 1} with a fairly long description`, qty: 1, unitPrice: 25, vatRate: 21 })),
};
const multi = text(buildInvoicePdf(many));
const pageCount = Number(multi.match(/\/Count (\d+)/)[1]);
assert.ok(pageCount >= 2, `paginates (got ${pageCount})`);
assert.ok(multi.includes('Line item 46'), 'last line item rendered');

// --- encoding -----------------------------------------------------------
const unicode = text(
  buildInvoicePdf({
    ...sample,
    seller: { ...sample.seller, name: 'Zażółć gęślą jaźń Sp. z o.o.' },
    meta: { ...sample.meta, currency: 'PLN', notes: 'Dziękuję — €100' },
  })
);
assert.ok(unicode.includes('Za'), 'latin1 text encoded');
assert.ok(unicode.includes('\\200'), 'euro sign encoded as WinAnsi 0x80');

// --- worker routes ------------------------------------------------------
const fakeEnv = { ASSETS: { fetch: async () => new Response('asset') } };
const health = await worker.fetch(new Request('https://x.test/api/health'), fakeEnv);
assert.equal(health.status, 200);
assert.equal((await health.json()).ok, true);

const noDb = await worker.fetch(new Request('https://x.test/api/config'), fakeEnv);
assert.equal(noDb.status, 503);
assert.equal((await noDb.json()).error, 'no_database');


// --- payhip checkout + license verification -----------------------------
function makeDb() {
  const keys = new Map();
  return {
    batch: async () => {},
    prepare(sql) {
      let args = [];
      const table = /payhip_keys/.test(sql) ? 'payhip' : /licenses/.test(sql) ? 'local' : 'other';
      return {
        bind(...a) { args = a; return this; },
        async first() {
          if (table === 'other') return null;
          const row = keys.get(table + ':' + args[0]);
          return row || null;
        },
        async run() {
          if (table === 'payhip') keys.set('payhip:' + args[0], { status: args[1], email: args[2], checked_at: args[3] });
          return { success: true };
        },
      };
    },
  };
}

const payhipEnv = {
  DB: makeDb(),
  ASSETS: { fetch: async () => new Response('asset') },
  PAYHIP_PRODUCT_LINK: 'https://payhip.com/b/AbC12',
  PAYHIP_PRODUCT_SECRET: 'prodsecret',
};

const cfg = await (await worker.fetch(new Request('https://x.test/api/config'), payhipEnv)).json();
assert.equal(cfg.provider, 'payhip');
assert.equal(cfg.paymentsEnabled, true);
assert.equal(cfg.checkoutUrl, 'https://payhip.com/buy?link=AbC12');
assert.equal(cfg.licenseVerification, true);
assert.equal(cfg.storeUrl, 'https://payhip.com/HelooYiv');

const bareKeyEnv = { ...payhipEnv, DB: makeDb(), PAYHIP_PRODUCT_LINK: 'AbC12' };
const bareCfg = await (await worker.fetch(new Request('https://x.test/api/config'), bareKeyEnv)).json();
assert.equal(bareCfg.checkoutUrl, 'https://payhip.com/buy?link=AbC12', 'bare product key accepted');

const unconfigured = await (await worker.fetch(new Request('https://x.test/api/config'), { DB: makeDb(), ASSETS: payhipEnv.ASSETS })).json();
assert.equal(unconfigured.paymentsEnabled, false);
assert.equal(unconfigured.checkoutUrl, null);

const realFetch = globalThis.fetch;
let verifyCalls = 0;

globalThis.fetch = async (url, init) => {
  verifyCalls += 1;
  assert.ok(String(url).startsWith('https://payhip.com/api/v2/license/verify?license_key='));
  assert.equal(init.headers['product-secret-key'], 'prodsecret');
  return new Response(JSON.stringify({ data: { enabled: true, license_key: 'WTKP4-66NL5-HMKQW-GFSCZ', buyer_email: 'buyer@example.com' } }), { status: 200 });
};

const good = await (await worker.fetch(new Request('https://x.test/api/license?key=wtkp4-66nl5-hmkqw-gfscz'), payhipEnv)).json();
assert.equal(good.valid, true, 'lowercase key normalised and verified');
assert.equal(good.source, 'payhip');
assert.equal(verifyCalls, 1);

// second check inside the cache window must not hit Payhip again
const cachedHit = await (await worker.fetch(new Request('https://x.test/api/license?key=WTKP4-66NL5-HMKQW-GFSCZ'), payhipEnv)).json();
assert.equal(cachedHit.valid, true);
assert.equal(cachedHit.cached, true);
assert.equal(verifyCalls, 1, 'cached license not re-verified');

// unknown key: Payhip answers with an empty body
globalThis.fetch = async () => new Response('', { status: 200 });
const unknown = await (await worker.fetch(new Request('https://x.test/api/license?key=AAAAA-BBBBB-CCCCC-DDDDD'), payhipEnv)).json();
assert.equal(unknown.valid, false);
assert.equal(unknown.reason, 'unknown_key');

// refunded key: present but disabled
globalThis.fetch = async () => new Response(JSON.stringify({ data: { enabled: false } }), { status: 200 });
const refunded = await (await worker.fetch(new Request('https://x.test/api/license?key=EEEEE-FFFFF-GGGGG-HHHHH'), payhipEnv)).json();
assert.equal(refunded.valid, false);
assert.equal(refunded.reason, 'disabled');

// bad format never reaches Payhip
globalThis.fetch = async () => { throw new Error('should not be called'); };
const malformed = await (await worker.fetch(new Request('https://x.test/api/license?key=nope'), payhipEnv)).json();
assert.equal(malformed.valid, false);
assert.equal(malformed.reason, 'invalid_format');

// Pro PDF requires a valid key
globalThis.fetch = async () => new Response(JSON.stringify({ data: { enabled: false } }), { status: 200 });
const noKey = await worker.fetch(
  new Request('https://x.test/api/pdf', { method: 'POST', body: JSON.stringify({ invoice: sample, license: 'ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ' }) }),
  payhipEnv
);
assert.equal(noKey.status, 402);
assert.equal((await noKey.json()).error, 'disabled');

// Pro PDF renders without the footer when Payhip says the key is good
globalThis.fetch = async () => new Response(JSON.stringify({ data: { enabled: true } }), { status: 200 });
const proEnv = { ...payhipEnv, DB: makeDb() };
const proPdf = await worker.fetch(
  new Request('https://x.test/api/pdf', { method: 'POST', body: JSON.stringify({ invoice: sample, license: 'GGGGG-HHHHH-IIIII-JJJJJ' }) }),
  proEnv
);
assert.equal(proPdf.status, 200);
assert.equal(proPdf.headers.get('content-type'), 'application/pdf');
const proText = text(new Uint8Array(await proPdf.arrayBuffer()));
assert.ok(proText.startsWith('%PDF-1.4'));
assert.ok(!proText.includes('FREE VERSION'), 'paid PDF has no footer line');

// Payhip unreachable must not silently unlock nor hard-lock with 402
globalThis.fetch = async () => { throw new Error('network down'); };
const downEnv = { ...payhipEnv, DB: makeDb() };
const unreachable = await worker.fetch(
  new Request('https://x.test/api/pdf', { method: 'POST', body: JSON.stringify({ invoice: sample, license: 'KKKKK-LLLLL-MMMMM-NNNNN' }) }),
  downEnv
);
assert.equal(unreachable.status, 503, 'verification outage is a server error, not a rejected license');

globalThis.fetch = realFetch;

console.log('all checks passed');
