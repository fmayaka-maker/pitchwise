import { json, PLANS } from '../_lib.js';

export async function onRequestGet({ env }) {
  return json({ plans: Object.values(PLANS), methods: { paystack: !!env.PAYSTACK_SECRET_KEY } });
}
