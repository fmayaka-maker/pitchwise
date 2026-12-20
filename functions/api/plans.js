import { json, PLANS, TIERS } from '../_lib.js';

export async function onRequestGet({ env }) {
  return json({ tiers: Object.values(TIERS), plans: Object.values(PLANS).filter((p) => !p.hidden), methods: { paystack: !!env.PAYSTACK_SECRET_KEY } });
}
