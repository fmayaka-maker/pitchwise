// Premium data is served only to signed-in Premium members.
import { readSession, tierRank } from './_lib.js';

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (url.pathname.startsWith('/data/premium')) {
    let user = null;
    try { user = await readSession(context.env, context.request); } catch (e) { /* no DB yet */ }
    // premium-<tier>.json, premium-codes-<tier>.json and premium-tips-<tier>.json need that tier or higher; premium.json (everything) needs Gold
    const need = (url.pathname.match(/^\/data\/premium-(?:codes-|tips-)?(gold|silver|bronze)\.json$/) || [])[1] || 'gold';
    if (!user?.premium || tierRank(user.tier) < tierRank(need)) return new Response('Premium only', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    const res = await context.next();
    const out = new Response(res.body, res);
    out.headers.set('Cache-Control', 'private, no-store');
    return out;
  }
  return context.next();
}
