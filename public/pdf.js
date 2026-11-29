// Dependency-free PDF generator for invoices. Works in Workers and in browsers.
// Produces a valid PDF 1.4 document with Helvetica/WinAnsi text.

const PAGE_W = 595.28;
const PAGE_H = 841.89;

/* ------------------------------------------------------------------ */
/* Encoding helpers                                                    */
/* ------------------------------------------------------------------ */

const SPECIAL = new Map([
  [0x20ac, 0x80], // euro sign
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x0178, 0x9f],
]);

function toWinAnsi(str) {
  const out = [];
  for (const ch of String(str)) {
    let code = ch.codePointAt(0);
    if (SPECIAL.has(code)) code = SPECIAL.get(code);
    else if (code > 255) code = 63; // '?'
    out.push(code);
  }
  return out;
}

function pdfString(str) {
  const codes = toWinAnsi(str);
  let s = '';
  for (const c of codes) {
    if (c === 0x28 || c === 0x29 || c === 0x5c) s += '\\' + String.fromCharCode(c);
    else if (c < 32 || c > 126) s += '\\' + c.toString(8).padStart(3, '0');
    else s += String.fromCharCode(c);
  }
  return s;
}

// Rough Helvetica advance widths, good enough for right/centre alignment.
function textWidth(str, size, bold = false) {
  let units = 0;
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (ch === ' ') units += 0.278;
    else if ('iljtfrI.,:;|\'!()[]'.includes(ch)) units += 0.3;
    else if ('mwMW—'.includes(ch)) units += 0.85;
    else if (c >= 48 && c <= 57) units += 0.556;
    else if (c >= 65 && c <= 90) units += 0.69;
    else units += 0.53;
  }
  return units * size * (bold ? 1.04 : 1);
}

/* ------------------------------------------------------------------ */
/* Document builder                                                    */
/* ------------------------------------------------------------------ */

class PdfDoc {
  constructor() {
    this.pages = [];
    this.current = null;
    this.newPage();
  }

  newPage() {
    this.current = [];
    this.pages.push(this.current);
    return this;
  }

  op(s) {
    this.current.push(s);
    return this;
  }

  text(x, y, str, { size = 10, bold = false, color = [0.1, 0.12, 0.16], align = 'left', width = 0 } = {}) {
    const font = bold ? '/F2' : '/F1';
    let tx = x;
    if (align === 'right') tx = x - textWidth(str, size, bold);
    else if (align === 'center') tx = x - textWidth(str, size, bold) / 2;
    const [r, g, b] = color;
    this.current.push(
      `BT ${font} ${size} Tf ${r} ${g} ${b} rg 1 0 0 1 ${tx.toFixed(2)} ${y.toFixed(2)} Tm (${pdfString(str)}) Tj ET`
    );
    return this;
  }

  line(x1, y1, x2, y2, { width = 0.8, color = [0.85, 0.87, 0.9] } = {}) {
    const [r, g, b] = color;
    this.current.push(
      `${r} ${g} ${b} RG ${width} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`
    );
    return this;
  }

  rect(x, y, w, h, { color = [0.96, 0.97, 0.99], radius = 0 } = {}) {
    const [r, g, b] = color;
    if (!radius) {
      this.current.push(`${r} ${g} ${b} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
    } else {
      const k = 0.5523 * radius;
      const x2 = x + w;
      const y2 = y + h;
      this.current.push(
        `${r} ${g} ${b} rg ${x + radius} ${y} m ${x2 - radius} ${y} l ` +
          `${x2 - radius + k} ${y} ${x2} ${y + radius - k} ${x2} ${y + radius} c ` +
          `${x2} ${y2 - radius} l ${x2} ${y2 - radius + k} ${x2 - radius + k} ${y2} ${x2 - radius} ${y2} c ` +
          `${x + radius} ${y2} l ${x + radius - k} ${y2} ${x} ${y2 - radius + k} ${x} ${y2 - radius} c ` +
          `${x} ${y + radius} l ${x} ${y + radius - k} ${x + radius - k} ${y} ${x + radius} ${y} c f`
      );
    }
    return this;
  }

  build() {
    const objects = [];
    const pageCount = this.pages.length;
    const firstPageObj = 5;
    const kids = [];
    for (let i = 0; i < pageCount; i++) kids.push(`${firstPageObj + i * 2} 0 R`);

    objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
    objects[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>`;
    objects[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
    objects[4] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`;

    this.pages.forEach((ops, i) => {
      const pageObj = firstPageObj + i * 2;
      const contentObj = pageObj + 1;
      objects[pageObj] =
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObj} 0 R >>`;
      const stream = ops.join('\n');
      objects[contentObj] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    });

    let out = '%PDF-1.4\n';
    const offsets = [];
    for (let i = 1; i < objects.length; i++) {
      if (objects[i] === undefined) continue;
      offsets[i] = out.length;
      out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
    }
    const xrefStart = out.length;
    out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < objects.length; i++) {
      out += offsets[i] === undefined ? '0000000000 65535 f \n' : `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
    return bytes;
  }
}

/* ------------------------------------------------------------------ */
/* Invoice rendering                                                   */
/* ------------------------------------------------------------------ */

const M = 46;
const CW = PAGE_W - M * 2;

const INK = [0.08, 0.1, 0.14];
const MUTED = [0.42, 0.46, 0.54];
const ACCENT = [0.13, 0.36, 0.86];
const LIGHT = [0.96, 0.97, 0.99];

export function money(value, currency) {
  const n = Number.isFinite(value) ? value : 0;
  const fixed = Math.abs(n).toFixed(2);
  const grouped = fixed.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${n < 0 ? '-' : ''}${symbol(currency)}${grouped}`;
}

function symbol(currency) {
  switch ((currency || 'EUR').toUpperCase()) {
    case 'USD':
      return '$';
    case 'GBP':
      return '£';
    case 'PLN':
      return '';
    default:
      return '€';
  }
}

export function currencySuffix(inv) {
  return (inv.meta?.currency || 'EUR').toUpperCase() === 'PLN' ? ' zl' : '';
}

function num(v) {
  const n = typeof v === 'string' ? parseFloat(String(v).replace(',', '.')) : v;
  return Number.isFinite(n) ? n : 0;
}

function clean(v, max = 200) {
  return String(v ?? '').slice(0, max);
}

function nonEmptyLines(...values) {
  return values.map((v) => clean(v, 160)).filter((v) => v.trim() !== '');
}

export function computeTotals(inv) {
  const items = Array.isArray(inv.items) ? inv.items.slice(0, 60) : [];
  const rows = items.map((it) => {
    const qty = num(it.qty);
    const unit = num(it.unitPrice);
    const rate = it.vatRate === '' || it.vatRate == null ? null : num(it.vatRate);
    const net = Math.round(qty * unit * 100) / 100;
    return { description: clean(it.description, 300), qty, unit, rate, net };
  });
  const byRate = new Map();
  for (const r of rows) {
    const key = r.rate == null ? 'none' : String(r.rate);
    byRate.set(key, (byRate.get(key) || 0) + r.net);
  }
  const vatLines = [...byRate.entries()].map(([key, net]) => ({
    rate: key === 'none' ? null : Number(key),
    net: Math.round(net * 100) / 100,
    vat: key === 'none' ? 0 : Math.round(net * (Number(key) / 100) * 100) / 100,
  }));
  const subtotal = Math.round(vatLines.reduce((s, l) => s + l.net, 0) * 100) / 100;
  const vatTotal = Math.round(vatLines.reduce((s, l) => s + l.vat, 0) * 100) / 100;
  return { rows, vatLines, subtotal, vatTotal, total: Math.round((subtotal + vatTotal) * 100) / 100 };
}

export function buildInvoicePdf(inv = {}, opts = {}) {
  const watermark = Boolean(opts.watermark);
  const doc = new PdfDoc();
  const currency = inv.meta?.currency || 'EUR';
  const suffix = currencySuffix(inv);
  const fmt = (v) => money(v, currency) + suffix;
  const totals = computeTotals(inv);
  const seller = inv.seller || {};
  const client = inv.client || {};
  const meta = inv.meta || {};

  let y = PAGE_H - M;
  const bottomLimit = 150;

  doc.rect(M, y - 54, CW, 60, { color: LIGHT, radius: 10 });
  doc.text(M + 16, y - 16, clean(seller.name || 'Your business', 60), { size: 15, bold: true, color: INK });
  const sellerLine = nonEmptyLines(seller.vat ? `VAT ${seller.vat}` : '', seller.kvk ? `KvK ${seller.kvk}` : '', seller.email).join('  ·  ');
  if (sellerLine) doc.text(M + 16, y - 33, sellerLine, { size: 8.5, color: MUTED });

  doc.text(PAGE_W - M - 16, y - 16, 'INVOICE', { size: 18, bold: true, color: ACCENT, align: 'right' });
  doc.text(PAGE_W - M - 16, y - 33, `No. ${clean(meta.number || '—', 40)}`, { size: 9, color: MUTED, align: 'right' });
  y -= 84;

  const colRight = M + CW / 2 + 12;
  doc.text(M, y, 'BILL TO', { size: 8, bold: true, color: MUTED });
  let cy = y - 15;
  const clientLines = [clean(client.name, 80), ...nonEmptyLines(client.address, client.city, client.country), client.vat ? `VAT ${clean(client.vat, 40)}` : ''].filter(Boolean);
  for (const l of clientLines.slice(0, 6)) {
    doc.text(M, cy, l, { size: 9.5, color: INK });
    cy -= 13;
  }

  const details = [
    ['Issue date', meta.date || ''],
    ['Due date', meta.dueDate || ''],
    ['Currency', currency],
    ['Terms', meta.terms || ''],
    ['Reference', meta.reference || ''],
  ].filter(([, v]) => v);
  let dy = y;
  for (const [label, value] of details) {
    doc.text(colRight, dy, label, { size: 9, color: MUTED });
    doc.text(PAGE_W - M, dy, clean(value, 60), { size: 9.5, color: INK, align: 'right' });
    dy -= 14;
  }
  y = Math.min(cy, dy) - 12;

  const cols = [
    { key: 'desc', x: M + 10, label: 'Description', align: 'left' },
    { key: 'qty', x: M + 318, label: 'Qty', align: 'right' },
    { key: 'unit', x: M + 382, label: 'Unit price', align: 'right' },
    { key: 'vat', x: M + 440, label: 'VAT', align: 'right' },
    { key: 'net', x: M + CW - 10, label: 'Amount', align: 'right' },
  ];

  const drawTableHeader = () => {
    doc.rect(M, y - 8, CW, 24, { color: LIGHT, radius: 6 });
    for (const c of cols) doc.text(c.x, y, c.label, { size: 8, bold: true, color: MUTED, align: c.align });
    y -= 26;
  };
  drawTableHeader();

  for (const row of totals.rows) {
    if (y < bottomLimit) {
      doc.newPage();
      y = PAGE_H - M;
      drawTableHeader();
    }
    const desc = row.description || 'Item';
    doc.text(cols[0].x, y, desc.slice(0, 62), { size: 9.5, color: INK });
    doc.text(cols[1].x, y, String(row.qty).replace('.', ','), { size: 9.5, color: INK, align: 'right' });
    doc.text(cols[2].x, y, fmt(row.unit), { size: 9.5, color: INK, align: 'right' });
    doc.text(cols[3].x, y, row.rate == null ? '—' : `${row.rate}%`, { size: 9.5, color: MUTED, align: 'right' });
    doc.text(cols[4].x, y, fmt(row.net), { size: 9.5, color: INK, align: 'right' });
    y -= 12;
    doc.line(M, y + 5, M + CW, y + 5);
    y -= 10;
  }

  if (y < 210) {
    doc.newPage();
    y = PAGE_H - M;
  }

  const tx = M + CW - 190;
  y -= 6;
  const totalRow = (label, value, bold = false, size = 9.5) => {
    doc.text(tx, y, label, { size, color: bold ? INK : MUTED, bold });
    doc.text(M + CW, y, value, { size: bold ? 12 : size, color: INK, bold, align: 'right' });
    y -= bold ? 20 : 15;
  };

  for (const line of totals.vatLines) {
    totalRow(`Subtotal (${line.rate == null ? 'no VAT' : line.rate + '%'})`, fmt(line.net));
    if (line.rate != null) totalRow(`VAT ${line.rate}%`, fmt(line.vat));
  }
  doc.line(tx, y + 8, M + CW, y + 8);
  totalRow('Total due', fmt(totals.total), true);

  y = Math.min(y, 150);
  doc.line(M, y + 6, tx - 20, y + 6);
  y -= 6;
  doc.text(M, y, 'PAYMENT DETAILS', { size: 8, bold: true, color: MUTED });
  y -= 15;
  const payLines = [
    seller.iban ? `IBAN ${clean(seller.iban, 40)}` : '',
    seller.bic ? `BIC ${clean(seller.bic, 20)}` : '',
    seller.bank ? clean(seller.bank, 60) : '',
    seller.email ? clean(seller.email, 60) : '',
  ].filter(Boolean);
  for (const l of payLines.slice(0, 5)) {
    doc.text(M, y, l, { size: 9, color: INK });
    y -= 12;
  }

  if (meta.notes) {
    y -= 6;
    doc.text(M, y, 'NOTES', { size: 8, bold: true, color: MUTED });
    y -= 14;
    for (const l of wrapText(clean(meta.notes, 700), 78).slice(0, 6)) {
      doc.text(M, y, l, { size: 9, color: MUTED });
      y -= 12;
    }
  }

  if (meta.vatNote) {
    y -= 4;
    for (const l of wrapText(clean(meta.vatNote, 300), 78).slice(0, 3)) {
      doc.text(M, y, l, { size: 8.5, color: MUTED });
      y -= 11;
    }
  }

  if (doc.pages.length === 1) {
    if (watermark) {
      doc.text(PAGE_W / 2, 60, 'FREE VERSION — plaininvoice', { size: 9, color: [0.62, 0.66, 0.74], align: 'center' });
    } else {
      doc.text(PAGE_W / 2, 60, 'Created with PlainInvoice', { size: 8, color: [0.62, 0.66, 0.74], align: 'center' });
    }
  }

  return doc.build();
}

function wrapText(text, maxChars) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > maxChars) {
      if (line) lines.push(line.trim());
      line = w;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (line) lines.push(line.trim());
  return lines;
}
