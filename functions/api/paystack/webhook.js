// Paystack webhook: grants Premium even if the buyer closes the page before returning.
// Set in Paystack dashboard → Settings → API Keys & Webhooks: https://YOUR-SITE/api/paystack/webhook
import { confirmPayment, verifySignature } from '../../_lib.js';

export async function onRequestPost({ env, request }) {
  const raw = await request.text();
  if (!(await verifySignature(env, raw, request.headers.get('x-paystack-signature')))) return new Response('bad signature', { status: 401 });
  try {
    const event = JSON.parse(raw);
    if (event.event === 'charge.success' && /^pw_[a-f0-9]{20}$/.test(event.data?.reference || '')) await confirmPayment(env, event.data.reference);
  } catch (e) { /* Paystack retries on non-200; we accept and log */ console.error('webhook', e.message); }
  return new Response('ok');
}
