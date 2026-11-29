import { buildInvoicePdf } from '/pdf.js';

const $ = (id) => document.getElementById(id);
const LS_DRAFT = 'pi_invoice_v1';
const LS_LICENSE = 'pi_license';

const state = {
  config: null,
  license: localStorage.getItem(LS_LICENSE) || '',
  invoice: null,
};

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

function nextNumber() {
  const year = new Date().getFullYear();
  const raw = localStorage.getItem('pi_counter');
  let n = Number.isFinite(parseInt(raw, 10)) ? parseInt(raw, 10) : 0;
  if (localStorage.getItem('pi_counter_year') !== String(year)) n = 0;
  return `INV-${year}-${String(n + 1).padStart(3, '0')}`;
}

function bumpCounter() {
  const year = new Date().getFullYear();
  let n = parseInt(localStorage.getItem('pi_counter') || '0', 10) || 0;
  if (localStorage.getItem('pi_counter_year') !== String(year)) n = 0;
  localStorage.setItem('pi_counter', String(n + 1));
  localStorage.setItem('pi_counter_year', String(year));
}

function emptyInvoice() {
  return {
    seller: { name: '', address: '', city: '', country: '', email: '', phone: '', vat: '', kvk: '', iban: '', bic: '', bank: '' },
    client: { name: '', address: '', city: '', country: '', vat: '' },
    meta: { number: nextNumber(), date: today(), dueDate: plusDays(14), terms: 'Net 14', reference: '', currency: 'EUR', notes: '', vatNote: '' },
    items: [{ description: '', qty: 1, unitPrice: 0, vatRate: 21 }],
  };
}

function loadDraft() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_DRAFT));
    if (raw && raw.seller && raw.meta && Array.isArray(raw.items)) return raw;
  } catch {}
  return emptyInvoice();
}

function saveDraft() {
  localStorage.setItem(LS_DRAFT, JSON.stringify(state.invoice));
}

/* ---------------- rendering the form ---------------- */

function setDot(obj, path, value) {
  const parts = path.split('.');
  let target = obj;
  for (let i = 0; i < parts.length - 1; i++) target = target[parts[i]];
  target[parts[parts.length - 1]] = value;
}

function renderItems() {
  const list = $('items');
  list.innerHTML = '';
  state.invoice.items.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'row-3';

    const desc = document.createElement('input');
    desc.type = 'text';
    desc.placeholder = 'Website redesign';
    desc.value = item.description;
    desc.addEventListener('input', () => {
      item.description = desc.value;
      saveDraft();
      renderPreview();
    });

    const qty = document.createElement('input');
    qty.type = 'number';
    qty.min = '0';
    qty.step = '0.5';
    qty.value = item.qty;
    qty.inputMode = 'decimal';
    qty.addEventListener('input', () => {
      item.qty = parseFloat(qty.value) || 0;
      saveDraft();
      renderPreview();
    });

    const price = document.createElement('input');
    price.type = 'number';
    price.min = '0';
    price.step = '0.01';
    price.value = item.unitPrice;
    price.inputMode = 'decimal';
    price.addEventListener('input', () => {
      item.unitPrice = parseFloat(price.value) || 0;
      saveDraft();
      renderPreview();
    });

    const vat = document.createElement('input');
    vat.type = 'number';
    vat.min = '0';
    vat.max = '100';
    vat.step = '1';
    vat.value = item.vatRate === null ? '' : item.vatRate;
    vat.placeholder = '—';
    vat.className = 'vat-cell';
    vat.addEventListener('input', () => {
      item.vatRate = vat.value === '' ? null : parseFloat(vat.value);
      saveDraft();
      renderPreview();
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'item-del';
    del.textContent = '×';
    del.title = 'Remove line';
    del.addEventListener('click', () => {
      if (state.invoice.items.length === 1) return;
      state.invoice.items.splice(index, 1);
      saveDraft();
      renderItems();
      renderPreview();
    });

    row.append(desc, qty, price, vat, del);
    list.append(row);
  });
}

function fillForm() {
  const inv = state.invoice;
  for (const input of document.querySelectorAll('[data-path]')) {
    const path = input.dataset.path;
    const value = path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), inv);
    input.value = value == null ? '' : value;
  }
}

function bindForm() {
  for (const input of document.querySelectorAll('[data-path]')) {
    input.addEventListener('input', () => {
      setDot(state.invoice, input.dataset.path, input.value);
      saveDraft();
      renderPreview();
    });
  }
}

/* ---------------- live preview ---------------- */

function fmtMoney(value, currency) {
  try {
    return new Intl.NumberFormat('en-IE', { style: 'currency', currency: currency || 'EUR' }).format(value || 0);
  } catch {
    return `${(value || 0).toFixed(2)} ${currency || 'EUR'}`;
  }
}

function computeTotals(inv) {
  const groups = new Map();
  for (const item of inv.items) {
    const net = (Number(item.qty) || 0) * (Number(item.unitPrice) || 0);
    const rate = item.vatRate === null || item.vatRate === '' ? 'none' : String(item.vatRate);
    groups.set(rate, (groups.get(rate) || 0) + net);
  }
  const lines = [...groups.entries()].map(([rate, net]) => ({
    rate: rate === 'none' ? null : Number(rate),
    net: Math.round(net * 100) / 100,
    vat: rate === 'none' ? 0 : Math.round(net * (Number(rate) / 100) * 100) / 100,
  }));
  const net = Math.round(lines.reduce((s, l) => s + l.net, 0) * 100) / 100;
  const vat = Math.round(lines.reduce((s, l) => s + l.vat, 0) * 100) / 100;
  return { lines, net, vat, total: Math.round((net + vat) * 100) / 100 };
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderPreview() {
  const inv = state.invoice;
  const cur = inv.meta.currency;
  const totals = computeTotals(inv);
  const box = $('preview');
  box.innerHTML = '';

  const head = el('div', null, 'ph');
  head.append(el('div', null, ''), el('div', null, 'inv-no'));
  head.firstChild.append(el('h3', inv.seller.name || 'Your business'));
  head.firstChild.append(el('div', [inv.seller.vat ? `VAT ${inv.seller.vat}` : '', inv.seller.email].filter(Boolean).join(' · '), 'meta-line'));
  head.lastChild.append(el('div', 'INVOICE'));
  head.lastChild.append(el('div', `No. ${inv.meta.number || '—'}`, 'meta-line'));
  box.append(head);

  const parties = el('div');
  parties.style.display = 'grid';
  parties.style.gridTemplateColumns = '1fr 1fr';
  parties.style.gap = '12px';
  parties.style.marginBottom = '10px';

  const to = el('div');
  to.append(el('div', 'BILL TO', 'meta-line'));
  to.append(el('div', inv.client.name || 'Client name'));
  if (inv.client.address) to.append(el('div', inv.client.address, 'meta-line'));
  if (inv.client.city) to.append(el('div', inv.client.city, 'meta-line'));
  if (inv.client.vat) to.append(el('div', `VAT ${inv.client.vat}`, 'meta-line'));

  const facts = el('div');
  facts.style.textAlign = 'right';
  facts.append(el('div', `Issued ${inv.meta.date || '—'}`, 'meta-line'));
  if (inv.meta.dueDate) facts.append(el('div', `Due ${inv.meta.dueDate}`, 'meta-line'));
  if (inv.meta.terms) facts.append(el('div', inv.meta.terms, 'meta-line'));
  parties.append(to, facts);
  box.append(parties);

  const table = el('table');
  const thead = el('thead');
  const hr = el('tr');
  hr.append(el('th', 'Description'), el('th', 'Qty', 'r'), el('th', 'Unit', 'r'), el('th', 'Amount', 'r'));
  thead.append(hr);
  const tbody = el('tbody');
  for (const item of inv.items) {
    const tr = el('tr');
    const amount = (Number(item.qty) || 0) * (Number(item.unitPrice) || 0);
    tr.append(
      el('td', item.description || '—'),
      el('td', String(item.qty), 'r'),
      el('td', fmtMoney(item.unitPrice, cur), 'r'),
      el('td', fmtMoney(amount, cur), 'r')
    );
    tbody.append(tr);
  }
  table.append(thead, tbody);
  box.append(table);

  const totalsBox = el('div', null, 'totals');
  for (const line of totals.lines) {
    const row = el('div');
    row.append(el('span', line.rate == null ? 'Subtotal (no VAT)' : `Subtotal (${line.rate}%)`), el('span', fmtMoney(line.net, cur)));
    totalsBox.append(row);
    if (line.rate != null) {
      const vatRow = el('div');
      vatRow.append(el('span', `VAT ${line.rate}%`), el('span', fmtMoney(line.vat, cur)));
      totalsBox.append(vatRow);
    }
  }
  const grand = el('div', null, 'grand');
  grand.append(el('span', 'Total due'), el('span', fmtMoney(totals.total, cur)));
  totalsBox.append(grand);
  box.append(totalsBox);

  if (inv.meta.notes) {
    const notes = el('div');
    notes.style.marginTop = '14px';
    notes.append(el('div', 'NOTES', 'meta-line'));
    notes.append(el('div', inv.meta.notes));
    box.append(notes);
  }

  if (!state.license) {
    box.append(el('div', 'Free version: the exported PDF carries a small "Made with PlainInvoice" line at the bottom.', 'watermark-note'));
  }

  $('total-preview').textContent = fmtMoney(totals.total, cur);
  $('export-pro').classList.toggle('hidden', !state.license);
  $('export-free').classList.toggle('hidden', Boolean(state.license));
  $('license-state').classList.toggle('hidden', !state.license);
}

/* ---------------- exports ---------------- */

function download(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function pdfName() {
  const n = (state.invoice.meta.number || 'invoice').replace(/[^A-Za-z0-9._-]/g, '-');
  return `${n}.pdf`;
}

function exportFree() {
  bumpCounter();
  const bytes = buildInvoicePdf(state.invoice, { watermark: true });
  download(bytes, pdfName());
}

async function exportPro() {
  const btn = $('export-pro');
  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = 'Preparing PDF…';
  try {
    const res = await fetch('/api/pdf', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invoice: state.invoice, license: state.license }),
    });
    if (res.status === 402) {
      showProStatus('This license is not valid anymore. Please activate it again.', true);
      return;
    }
    if (!res.ok) {
      showProStatus('The server could not build the PDF. Please try again in a minute.', true);
      return;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    bumpCounter();
    download(bytes, pdfName());
  } catch {
    showProStatus('Network problem. Please try again.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

/* ---------------- license & payment ---------------- */

function setLicense(key) {
  const clean = String(key || '').trim().toUpperCase();
  state.license = clean;
  if (clean) localStorage.setItem(LS_LICENSE, clean);
  else localStorage.removeItem(LS_LICENSE);
  $('license-key-shown').textContent = clean;
  renderPreview();
}

function showProStatus(message, isError = false) {
  const box = $('pro-status');
  box.textContent = message;
  box.className = 'note';
  if (isError) {
    box.style.background = '#fdf1f1';
    box.style.borderColor = '#f3d4d4';
    box.style.color = '#a33232';
  } else {
    box.style.cssText = '';
  }
  box.classList.remove('hidden');
}

let paypalRendered = false;

async function openProModal() {
  $('pro-modal').classList.add('open');
  if (state.license) {
    $('license-active').classList.remove('hidden');
    $('license-key-shown').textContent = state.license;
    return;
  }
  $('license-active').classList.add('hidden');
  await loadPayPal();
}

async function loadPayPal() {
  if (paypalRendered) return;
  const config = state.config || (await fetchConfig());
  if (!config || !config.paymentsEnabled || !config.paypalClientId) {
    $('paypal-slot').classList.add('hidden');
    $('payments-off').classList.remove('hidden');
    return;
  }
  await new Promise((resolve, reject) => {
    if (window.paypal) return resolve();
    const s = document.createElement('script');
    s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(config.paypalClientId)}&currency=EUR&intent=capture&components=buttons`;
    s.onload = resolve;
    s.onerror = reject;
    document.head.append(s);
  }).catch(() => {
    showProStatus('Could not load PayPal. Check your connection or try another browser.', true);
  });
  if (!window.paypal) return;

  window.paypal
    .Buttons({
      style: { layout: 'vertical', color: 'blue', shape: 'rect', label: 'paypal' },
      createOrder: async () => {
        const res = await fetch('/api/checkout', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.id) throw new Error(data.error || 'order_failed');
        return data.id;
      },
      onApprove: async (data) => {
        showProStatus('Confirming your payment…');
        const res = await fetch('/api/checkout/capture', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orderId: data.orderID }),
        });
        const result = await res.json().catch(() => ({}));
        if (!res.ok || !result.license) {
          showProStatus('The payment could not be confirmed automatically. If money was taken, reply to the PayPal receipt and you will get a key.', true);
          return;
        }
        setLicense(result.license);
        showProStatus('Payment confirmed. Your Pro license is active in this browser — keep the key below so you can activate it on another device.');
        $('license-active').classList.remove('hidden');
      },
      onError: () => showProStatus('PayPal reported an error. Nothing was charged if you did not complete the payment.', true),
    })
    .render('#paypal-slot');
  paypalRendered = true;
}

async function fetchConfig() {
  try {
    const res = await fetch('/api/config');
    if (!res.ok) return null;
    state.config = await res.json();
    return state.config;
  } catch {
    return null;
  }
}

async function activateKey() {
  const input = $('license-input');
  const key = input.value.trim().toUpperCase();
  if (!key) return;
  showProStatus('Checking the key…');
  try {
    const res = await fetch(`/api/license?key=${encodeURIComponent(key)}`);
    const data = await res.json().catch(() => ({}));
    if (data.valid) {
      setLicense(key);
      showProStatus('License activated in this browser.');
      $('license-active').classList.remove('hidden');
    } else {
      showProStatus('That key is not valid. Check for typos, or use the key from your payment confirmation.', true);
    }
  } catch {
    showProStatus('Could not reach the server. Try again in a minute.', true);
  }
}

/* ---------------- wiring ---------------- */

function init() {
  state.invoice = loadDraft();
  fillForm();
  bindForm();
  renderItems();
  renderPreview();

  $('add-item').addEventListener('click', () => {
    state.invoice.items.push({ description: '', qty: 1, unitPrice: 0, vatRate: 21 });
    saveDraft();
    renderItems();
    renderPreview();
  });

  $('export-free').addEventListener('click', exportFree);
  $('export-pro').addEventListener('click', exportPro);

  $('buy').addEventListener('click', openProModal);
  $('buy-2').addEventListener('click', openProModal);
  $('modal-close').addEventListener('click', () => $('pro-modal').classList.remove('open'));
  $('pro-modal').addEventListener('click', (e) => {
    if (e.target === $('pro-modal')) $('pro-modal').classList.remove('open');
  });
  $('activate').addEventListener('click', activateKey);
  $('license-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') activateKey();
  });

  $('reset').addEventListener('click', () => {
    if (!confirm('Clear this invoice and start a new one? Saved client details are not kept.')) return;
    localStorage.removeItem(LS_DRAFT);
    state.invoice = emptyInvoice();
    fillForm();
    renderItems();
    renderPreview();
    saveDraft();
  });

  $('vat-preset').addEventListener('change', (e) => {
    const mode = e.target.value;
    state.invoice.meta.vatNote = '';
    if (mode === 'reverse') {
      state.invoice.items.forEach((i) => (i.vatRate = null));
      state.invoice.meta.vatNote = 'VAT reverse charge: VAT to be accounted for by the recipient (Art. 196, Council Directive 2006/112/EC).';
    } else if (mode === 'exempt') {
      state.invoice.items.forEach((i) => (i.vatRate = null));
      state.invoice.meta.vatNote = 'VAT exempt supply.';
    } else if (mode === 'zero') {
      state.invoice.items.forEach((i) => (i.vatRate = 0));
      state.invoice.meta.vatNote = '';
    } else if (mode === '21') {
      state.invoice.items.forEach((i) => (i.vatRate = 21));
    } else if (mode === '9') {
      state.invoice.items.forEach((i) => (i.vatRate = 9));
    }
    saveDraft();
    renderItems();
    renderPreview();
  });

  fetchConfig();
}

init();
