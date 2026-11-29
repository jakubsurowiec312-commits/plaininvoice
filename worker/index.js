import { buildInvoicePdf } from './pdf.js';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const PRICE = { amount: '19.00', currency: 'EUR' };

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}

async function ensureSchema(db) {
  try {
    await db.batch([
      db.prepare(
        `CREATE TABLE IF NOT EXISTS licenses (
           license_key TEXT PRIMARY KEY,
           order_id TEXT UNIQUE,
           email TEXT,
           status TEXT NOT NULL DEFAULT 'active',
           created_at TEXT NOT NULL
         )`
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS events (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           name TEXT NOT NULL,
           detail TEXT,
           created_at TEXT NOT NULL
         )`
      ),
    ]);
  } catch {
    // Tables already exist or schema is being created concurrently.
  }
}

function randomKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `PI-${hex.slice(0, 8)}-${hex.slice(8, 16)}-${hex.slice(16, 24)}`.toUpperCase();
}

async function paypalAuth(env) {
  if (!env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET) return null;
  const base = env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  const auth = btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`);
  const res = await fetch(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${auth}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (!data.access_token) return null;
  return { token: data.access_token, base };
}

async function logEvent(db, name, detail = '') {
  try {
    await db.prepare('INSERT INTO events (name, detail, created_at) VALUES (?, ?, ?)').bind(name, detail, new Date().toISOString()).run();
  } catch {}
}

function handleConfig(env) {
  return json({
    paypalClientId: env.PAYPAL_CLIENT_ID || null,
    paypalEnv: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox',
    paymentsEnabled: Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET),
    price: PRICE,
    product: 'PlainInvoice Pro — lifetime license',
  });
}

async function handleCreateOrder(env) {
  const auth = await paypalAuth(env);
  if (!auth) return json({ error: 'payments_not_configured' }, 503);
  const res = await fetch(`${auth.base}/v2/checkout/orders`, {
    method: 'POST',
    headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [
        {
          description: 'PlainInvoice Pro — lifetime license',
          amount: { currency_code: PRICE.currency, value: PRICE.amount },
        },
      ],
      application_context: {
        brand_name: 'PlainInvoice',
        user_action: 'PAY_NOW',
        shipping_preference: 'NO_SHIPPING',
      },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) return json({ error: 'order_failed' }, 502);
  await logEvent(env.DB, 'order_created', data.id);
  return json({ id: data.id });
}

async function handleCapture(env, body) {
  const orderId = String(body?.orderId || '');
  if (!/^[A-Z0-9-]{6,40}$/i.test(orderId)) return json({ error: 'invalid_order' }, 400);

  const existing = await env.DB.prepare('SELECT license_key FROM licenses WHERE order_id = ?').bind(orderId).first();
  if (existing) return json({ license: existing.license_key, already: true });

  const auth = await paypalAuth(env);
  if (!auth) return json({ error: 'payments_not_configured' }, 503);

  const res = await fetch(`${auth.base}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
    method: 'POST',
    headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' },
    body: '{}',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.status !== 'COMPLETED') {
    await logEvent(env.DB, 'capture_failed', `${orderId}:${data?.status || res.status}`);
    return json({ error: 'capture_failed', status: data?.status || res.status }, 402);
  }

  const unit = data?.purchase_units?.[0];
  const paid = unit?.payments?.captures?.[0]?.amount;
  if (!paid || paid.currency_code !== PRICE.currency || Number(paid.value) + 0.001 < Number(PRICE.amount)) {
    await logEvent(env.DB, 'amount_mismatch', orderId);
    return json({ error: 'amount_mismatch' }, 402);
  }

  const email = data?.payer?.email_address || null;
  const key = randomKey();
  await env.DB.prepare('INSERT INTO licenses (license_key, order_id, email, status, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(key, orderId, email, 'active', new Date().toISOString())
    .run();
  await logEvent(env.DB, 'license_issued', orderId);
  return json({ license: key });
}

async function handleLicenseCheck(env, key) {
  if (!key) return json({ valid: false });
  const row = await env.DB.prepare('SELECT status FROM licenses WHERE license_key = ?').bind(key).first();
  return json({ valid: Boolean(row && row.status === 'active') });
}

async function handlePdf(env, body) {
  const key = String(body?.license || '').trim();
  const row = key ? await env.DB.prepare('SELECT status FROM licenses WHERE license_key = ?').bind(key).first() : null;
  if (!row || row.status !== 'active') return json({ error: 'license_required' }, 402);

  const invoice = body?.invoice;
  if (!invoice || typeof invoice !== 'object') return json({ error: 'invalid_invoice' }, 400);

  const bytes = buildInvoicePdf(invoice, { watermark: false });
  const name = String(invoice?.meta?.number || 'invoice').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40) || 'invoice';
  return new Response(bytes, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${name}.pdf"`,
      'cache-control': 'no-store',
    },
  });
}

async function handleStats(env, request) {
  const token = request.headers.get('x-admin-token') || new URL(request.url).searchParams.get('token');
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) return json({ error: 'unauthorized' }, 401);
  const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM licenses WHERE status = 'active'").first();
  const orders = await env.DB.prepare('SELECT COUNT(*) AS n FROM events').first();
  return json({ active_licenses: active?.n || 0, events: orders?.n || 0, price: PRICE });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    if (pathname === '/api/health') {
      return json({ ok: true, service: 'plaininvoice', time: new Date().toISOString() });
    }
    if (!env.DB) return json({ error: 'no_database' }, 503);
    await ensureSchema(env.DB);

    try {
      if (pathname === '/api/config' && request.method === 'GET') return handleConfig(env);
      if (pathname === '/api/checkout' && request.method === 'POST') return handleCreateOrder(env);
      if (pathname === '/api/checkout/capture' && request.method === 'POST') {
        return handleCapture(env, await request.json().catch(() => null));
      }
      if (pathname === '/api/license' && request.method === 'GET') {
        return handleLicenseCheck(env, url.searchParams.get('key'));
      }
      if (pathname === '/api/pdf' && request.method === 'POST') {
        return handlePdf(env, await request.json().catch(() => null));
      }
      if (pathname === '/api/stats' && request.method === 'GET') return handleStats(env, request);
      return json({ error: 'not_found' }, 404);
    } catch (err) {
      return json({ error: 'server_error', message: String(err?.message || err) }, 500);
    }
  },
};
