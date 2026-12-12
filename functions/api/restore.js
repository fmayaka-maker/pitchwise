// Restore Premium on a new device: email + Paystack payment reference must match a paid payment.
import { json, confirmPayment, makeSession, sessionCookie } from '../_lib.js';

export async function onRequestPost({ env, request }) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const reference = String(body.reference || '').trim();
  const fail = () => json({ error: 'We could not find a paid Premium plan for that email and reference.' }, 404);
  if (!email || !/^pw_[a-f0-9]{20}$/.test(reference)) return fail();
  const pay = await env.DB.prepare('SELECT email FROM payments WHERE reference = ?').bind(reference).first();
  if (!pay || pay.email !== email) return fail();
  try {
    const r = await confirmPayment(env, reference);
    if (!r.ok) return fail();
  } catch (e) { return fail(); }
  const row = await env.DB.prepare('SELECT premium_until FROM members WHERE email = ?').bind(email).first();
  if (!row || new Date(row.premium_until) <= new Date()) return json({ error: 'That Premium plan has ended. Choose a plan to renew.' }, 410);
  const cookie = sessionCookie(await makeSession(env, email, row.premium_until));
  return json({ user: { email, premium: true, premiumUntil: row.premium_until } }, 200, { 'Set-Cookie': cookie });
}
