import { buildInvoicePdf } from './pdf.js';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const PRICE = { amount: '19.00', currency: 'EUR' };

// Payhip is the storefront and the payment processor: buyers pay there, Payhip
// issues a license key per sale and this worker verifies that key against
// Payhip's license API (authenticated with the product secret key).
const PAYHIP_STORE = 'https://payhip.com/HelooYiv';
const PAYHIP_VERIFY_URL = 'https://payhip.com/api/v2/license/verify';
const KEY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_PATTERN = /^[A-Z0-9]{3,}(?:-[A-Z0-9]{3,}){1,5}$/;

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
        `CREATE TABLE IF NOT EXISTS payhip_keys (
           license_key TEXT PRIMARY KEY,
           status TEXT NOT NULL,
           email TEXT,
           checked_at TEXT NOT NULL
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

async function logEvent(db, name, detail = '') {
  try {
    await db.prepare('INSERT INTO events (name, detail, created_at) VALUES (?, ?, ?)').bind(name, detail, new Date().toISOString()).run();
  } catch {}
}

function normalizeKey(key) {
  return String(key || '').trim().toUpperCase().replace(/\s+/g, '');
}

/** Product key from PAYHIP_PRODUCT_LINK (accepts a bare key or any payhip.com/b/... URL). */
function payhipProductKey(env) {
  const raw = String(env.PAYHIP_PRODUCT_LINK || '').trim();
  if (!raw) return null;
  let key = raw;
  const inPath = raw.indexOf('payhip.com/b/');
  if (inPath >= 0) {
    key = raw.slice(inPath + 13).split(/[?#/]/)[0];
  } else {
    const inQuery = raw.indexOf('link=');
    if (inQuery >= 0) key = raw.slice(inQuery + 5).split(/[&#]/)[0];
  }
  key = key.replace(/[^A-Za-z0-9]/g, "");
  return key.length >= 3 && key.length <= 24 ? key : null;
}

function checkoutUrl(env) {
  const key = payhipProductKey(env);
  return key ? `https://payhip.com/buy?link=${encodeURIComponent(key)}` : null;
}

function handleConfig(env) {
  return json({
    provider: 'payhip',
    paymentsEnabled: Boolean(payhipProductKey(env)),
    checkoutUrl: checkoutUrl(env),
    storeUrl: PAYHIP_STORE,
    licenseVerification: Boolean(env.PAYHIP_PRODUCT_SECRET),
    price: PRICE,
    product: 'PlainInvoice Pro — lifetime license',
  });
}

/**
 * Ask Payhip whether a license key is real and still enabled.
 * Payhip answers with an empty body for a key it does not know, and returns
 * `enabled: false` for a refunded or manually disabled key.
 */
async function verifyPayhipKey(env, key) {
  const secret = env.PAYHIP_PRODUCT_SECRET;
  if (!secret) return { valid: false, reason: 'verification_not_configured' };

  let res;
  try {
    res = await fetch(`${PAYHIP_VERIFY_URL}?license_key=${encodeURIComponent(key)}`, {
      headers: { 'product-secret-key': secret, accept: 'application/json' },
    });
  } catch {
    return { valid: false, reason: 'verification_unavailable' };
  }

  if (!res.ok) {
    return {
      valid: false,
      reason: res.status === 401 || res.status === 403 ? 'verification_rejected' : 'verification_unavailable',
    };
  }

  const body = await res.text();
  if (!body.trim()) return { valid: false, reason: 'unknown_key', cache: true };

  let data;
  try {
    data = JSON.parse(body)?.data;
  } catch {
    return { valid: false, reason: 'verification_unavailable' };
  }
  if (!data) return { valid: false, reason: 'unknown_key', cache: true };

  const valid = data.enabled === true;
  return {
    valid,
    reason: valid ? 'ok' : 'disabled',
    cache: true,
    email: data.buyer_email || null,
    productLink: data.product_link || null,
  };
}

/** Valid if the key is a local license or a live Payhip license (cached for a day). */
async function resolveLicense(env, key) {
  const clean = normalizeKey(key);
  if (!KEY_PATTERN.test(clean)) return { valid: false, reason: 'invalid_format' };

  const local = await env.DB.prepare('SELECT status FROM licenses WHERE license_key = ?')
    .bind(clean)
    .first()
    .catch(() => null);
  if (local && local.status === 'active') return { valid: true, source: 'local' };

  const cached = await env.DB.prepare('SELECT status, checked_at FROM payhip_keys WHERE license_key = ?')
    .bind(clean)
    .first()
    .catch(() => null);
  const cachedAt = cached ? Date.parse(cached.checked_at) : NaN;
  if (Number.isFinite(cachedAt) && Date.now() - cachedAt < KEY_CACHE_TTL_MS) {
    return { valid: cached.status === 'active', source: 'payhip', cached: true };
  }

  const result = await verifyPayhipKey(env, clean);
  if (result.cache) {
    try {
      await env.DB.prepare(
        `INSERT INTO payhip_keys (license_key, status, email, checked_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(license_key) DO UPDATE SET status = excluded.status, email = excluded.email, checked_at = excluded.checked_at`
      )
        .bind(clean, result.valid ? 'active' : 'disabled', result.email || null, new Date().toISOString())
        .run();
    } catch {}
  }
  return { valid: result.valid, reason: result.reason, source: 'payhip' };
}

async function handleLicenseCheck(env, key) {
  const result = await resolveLicense(env, key);
  return json({
    valid: result.valid,
    source: result.source || null,
    cached: Boolean(result.cached),
    reason: result.valid ? null : result.reason || null,
  });
}

async function handlePdf(env, body) {
  const result = await resolveLicense(env, body?.license);
  if (!result.valid) {
    const reason = result.reason || 'license_required';
    const status = reason === 'verification_unavailable' ? 503 : 402;
    return json({ error: reason === 'ok' ? 'license_required' : reason }, status);
  }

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
  const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM payhip_keys WHERE status = 'active'").first();
  const orders = await env.DB.prepare('SELECT COUNT(*) AS n FROM events').first();
  return json({
    active_licenses: active?.n || 0,
    events: orders?.n || 0,
    price: PRICE,
    checkout: { provider: 'payhip', url: checkoutUrl(env), store: PAYHIP_STORE },
  });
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
