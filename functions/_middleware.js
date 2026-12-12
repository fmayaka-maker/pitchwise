// Premium data is served only to signed-in Premium members.
import { readSession } from './_lib.js';

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (url.pathname.startsWith('/data/premium')) {
    let user = null;
    try { user = await readSession(context.env, context.request); } catch (e) { /* no DB yet */ }
    if (!user?.premium) return new Response('Premium only', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    const res = await context.next();
    const out = new Response(res.body, res);
    out.headers.set('Cache-Control', 'private, no-store');
    return out;
  }
  return context.next();
}
