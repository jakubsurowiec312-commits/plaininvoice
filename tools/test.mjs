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

console.log('all checks passed');
