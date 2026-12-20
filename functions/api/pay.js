// Start a Paystack checkout (M-Pesa, Airtel Money, cards). Amount is in KES.
import { json, PLANS, paystack } from '../_lib.js';

export async function onRequestPost({ env, request }) {
  if (!env.PAYSTACK_SECRET_KEY) return json({ error: 'Payments open soon.' }, 503);
  const body = await request.json().catch(() => ({}));
  const plan = PLANS[body.plan];
  const email = String(body.email || '').trim().toLowerCase();
  if (!plan || plan.hidden) return json({ error: 'Choose a plan.' }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json({ error: 'Enter a valid email address.' }, 400);

  const reference = 'pw_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const amount = plan.kes * 100; // Paystack uses the smallest unit
  const origin = new URL(request.url).origin;
  try {
    await env.DB.prepare('INSERT INTO payments (reference, email, plan, amount, currency) VALUES (?, ?, ?, ?, ?)').bind(reference, email, plan.id, amount, 'KES').run();
    const data = await paystack(env, '/transaction/initialize', {
      method: 'POST',
      body: JSON.stringify({
        email, amount, currency: 'KES', reference,
        callback_url: `${origin}/api/verify`,
        channels: ['mobile_money', 'card'],
        metadata: { plan: plan.id, custom_fields: [{ display_name: 'Plan', variable_name: 'plan', value: plan.name }] },
      }),
    });
    return json({ reference, redirect: data.authorization_url });
  } catch (e) {
    return json({ error: 'Could not start the payment. Please try again.' }, 502);
  }
}
