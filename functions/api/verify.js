// Paystack sends the buyer back here after checkout: confirm, unlock Premium on this device, go home.
import { confirmPayment, makeSession, sessionCookie } from '../_lib.js';

export async function onRequestGet({ env, request }) {
  const url = new URL(request.url);
  const reference = url.searchParams.get('reference') || url.searchParams.get('trxref') || '';
  const home = (ok) => new Response(null, { status: 302, headers: { Location: `/?premium=${ok ? 1 : 0}` } });
  if (!/^pw_[a-f0-9]{20}$/.test(reference)) return home(false);
  try {
    const r = await confirmPayment(env, reference);
    if (!r.ok) return home(false);
    const row = await env.DB.prepare('SELECT premium_until FROM members WHERE email = ?').bind(r.email).first();
    const res = home(true);
    res.headers.append('Set-Cookie', sessionCookie(await makeSession(env, r.email, row.premium_until)));
    return res;
  } catch (e) {
    return home(false);
  }
}
