// Shared helpers for Pitchwise payments on Cloudflare Pages Functions.
// Bindings: DB (D1). Secrets: PAYSTACK_SECRET_KEY. Optional: PAYSTACK_API (testing only).

export const PLANS = {
  week: { id: 'week', name: 'Weekly', days: 7, kes: 299 },
  month: { id: 'month', name: 'Monthly', days: 30, kes: 999 },
  year: { id: 'year', name: 'Season (12 months)', days: 365, kes: 7499 },
};

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hmac(alg, key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: alg }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Session key is derived from the Paystack secret, so there is no extra secret to manage
const sessionKey = (env) => 'pitchwise-session:' + (env.PAYSTACK_SECRET_KEY || 'dev');

// Cookie: base64(email|until) . signature
export async function makeSession(env, email, until) {
  const body = btoa(`${email}|${until}`);
  return `${body}.${await hmac('SHA-256', sessionKey(env), body)}`;
}
export async function readSession(env, request) {
  const m = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)pw_premium=([^;]+)/);
  if (!m) return null;
  const [body, sig] = m[1].split('.');
  if (!body || !sig || !safeEqual(sig, await hmac('SHA-256', sessionKey(env), body))) return null;
  const [email] = atob(body).split('|');
  // always re-check the database, so expiry/refunds apply immediately
  const row = await env.DB.prepare('SELECT email, premium_until FROM members WHERE email = ?').bind(email).first();
  if (!row) return null;
  return { email: row.email, premiumUntil: row.premium_until, premium: new Date(row.premium_until) > new Date() };
}
export const sessionCookie = (value, maxAgeDays = 400) =>
  `pw_premium=${value}; Path=/; Max-Age=${maxAgeDays * 86400}; HttpOnly; Secure; SameSite=Lax`;

export function paystack(env, path, init = {}) {
  const base = env.PAYSTACK_API || 'https://api.paystack.co';
  return fetch(base + path, { ...init, headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) } })
    .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok || !j.status) throw new Error(j.message || 'Paystack request failed'); return j.data; });
}

export async function verifySignature(env, rawBody, signature) {
  if (!env.PAYSTACK_SECRET_KEY || !signature) return false;
  return safeEqual(await hmac('SHA-512', env.PAYSTACK_SECRET_KEY, rawBody), signature);
}

// Confirm a transaction with Paystack and grant Premium once (idempotent per reference)
export async function confirmPayment(env, reference) {
  const pay = await env.DB.prepare('SELECT * FROM payments WHERE reference = ?').bind(reference).first();
  if (!pay) return { ok: false, reason: 'unknown' };
  if (pay.status === 'paid') return { ok: true, email: pay.email };
  const d = await paystack(env, '/transaction/verify/' + encodeURIComponent(reference));
  if (d.status !== 'success') {
    if (['failed', 'abandoned', 'reversed'].includes(d.status)) await env.DB.prepare("UPDATE payments SET status = 'failed' WHERE reference = ? AND status = 'pending'").bind(reference).run();
    return { ok: false, reason: d.status };
  }
  if (d.amount < pay.amount || d.currency !== pay.currency) return { ok: false, reason: 'amount' };
  const plan = PLANS[pay.plan];
  const row = await env.DB.prepare('SELECT premium_until FROM members WHERE email = ?').bind(pay.email).first();
  const start = row && new Date(row.premium_until) > new Date() ? new Date(row.premium_until) : new Date();
  const until = new Date(start.getTime() + plan.days * 864e5).toISOString();
  // mark paid first (guards against double-granting if webhook and redirect arrive together)
  const upd = await env.DB.prepare("UPDATE payments SET status = 'paid', paid_at = datetime('now') WHERE reference = ? AND status = 'pending'").bind(reference).run();
  if (upd.meta.changes === 1) {
    await env.DB.prepare('INSERT INTO members (email, premium_until) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET premium_until = excluded.premium_until').bind(pay.email, until).run();
  }
  return { ok: true, email: pay.email };
}
