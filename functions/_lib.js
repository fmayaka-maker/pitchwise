// Shared helpers for Pitchwise payments on Cloudflare Pages Functions.
// Bindings: DB (D1). Secrets: PAYSTACK_SECRET_KEY. Optional: PAYSTACK_API (testing only).

// Premium tiers, by how likely their slips are to win. A tier opens its own slips and every lower tier's.
export const TIERS = {
  gold: { id: 'gold', name: 'Gold', rank: 3, about: '3–4 teams, each at odds 2.00–2.60 and rated about 48%+ likely (the highest chance at these odds)' },
  silver: { id: 'silver', name: 'Silver', rank: 2, about: '3–4 teams, each at odds 2.00–3.00 and rated 45%+ likely' },
  bronze: { id: 'bronze', name: 'Bronze', rank: 1, about: '3–4 teams, each at odds 2.00–3.60 and rated 40%+ likely: the biggest payouts' },
};
const PERIODS = { week: { days: 7, label: '1 week' }, month: { days: 30, label: '1 month' }, year: { days: 365, label: '12 months' } };
const PRICES = { // KES
  bronze: { week: 299, month: 999, year: 7499 },
  silver: { week: 499, month: 1699, year: 12999 },
  gold: { week: 799, month: 2699, year: 19999 },
};
export const PLANS = {};
for (const [tier, p] of Object.entries(PRICES)) for (const [period, kes] of Object.entries(p))
  PLANS[`${tier}-${period}`] = { id: `${tier}-${period}`, tier, period, name: `${TIERS[tier].name} · ${PERIODS[period].label}`, days: PERIODS[period].days, kes };
// plans sold before the tiers (kept so their payments still confirm): Bronze
for (const [period, kes] of Object.entries(PRICES.bronze)) PLANS[period] = { ...PLANS[`bronze-${period}`], id: period, hidden: true };
export const tierRank = (t) => TIERS[t]?.rank || 0;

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
  const premium = new Date(row.premium_until) > new Date();
  const tiers = {};
  const rs = await env.DB.prepare('SELECT tier, until FROM member_tiers WHERE email = ?').bind(email).all().catch(() => ({ results: [] }));
  for (const t of rs.results || []) if (new Date(t.until) > new Date()) tiers[t.tier] = t.until;
  // members from before the tiers keep full access until their plan ends
  const tier = Object.keys(tiers).sort((a, b) => tierRank(b) - tierRank(a))[0] || (premium ? 'gold' : null);
  return { email: row.email, premiumUntil: row.premium_until, premium, tier, tiers };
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
  // time is added to the bought tier; overall membership runs to the latest tier end
  const trow = await env.DB.prepare('SELECT until FROM member_tiers WHERE email = ? AND tier = ?').bind(pay.email, plan.tier).first().catch(() => null);
  const tStart = trow && new Date(trow.until) > new Date() ? new Date(trow.until) : new Date();
  const tierUntil = new Date(tStart.getTime() + plan.days * 864e5).toISOString();
  const row = await env.DB.prepare('SELECT premium_until FROM members WHERE email = ?').bind(pay.email).first();
  const until = row && new Date(row.premium_until) > new Date(tierUntil) ? row.premium_until : tierUntil;
  // mark paid first (guards against double-granting if webhook and redirect arrive together)
  const upd = await env.DB.prepare("UPDATE payments SET status = 'paid', paid_at = datetime('now') WHERE reference = ? AND status = 'pending'").bind(reference).run();
  if (upd.meta.changes === 1) {
    await env.DB.prepare('INSERT INTO members (email, premium_until) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET premium_until = excluded.premium_until').bind(pay.email, until).run();
    await env.DB.prepare('INSERT INTO member_tiers (email, tier, until) VALUES (?, ?, ?) ON CONFLICT(email, tier) DO UPDATE SET until = excluded.until').bind(pay.email, plan.tier, tierUntil).run();
  }
  return { ok: true, email: pay.email };
}
