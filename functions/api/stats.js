// Public visitor statistics (anonymous totals and countries), cached for 5 minutes.
import { json } from '../_lib.js';

export async function onRequestGet({ env }) {
  if (!env.DB) return json({ total: 0, today: { visitors: 0, views: 0 }, countries: [] });
  const now = Date.now();
  const cached = await env.DB.prepare("SELECT value, at FROM cache WHERE key = 'stats'").first().catch(() => null);
  if (cached && now - cached.at < 5 * 60e3) return json(JSON.parse(cached.value), 200, { 'Cache-Control': 'public, max-age=120' });
  const day = new Date(now).toISOString().slice(0, 10);
  const since = new Date(now - 29 * 864e5).toISOString().slice(0, 10);
  try {
    const [tot, td, cs, views] = await env.DB.batch([
      env.DB.prepare('SELECT COUNT(*) AS n FROM visitors'),
      env.DB.prepare('SELECT COALESCE(SUM(visitors),0) AS visitors, COALESCE(SUM(views),0) AS views FROM visit_stats WHERE day = ?').bind(day),
      env.DB.prepare('SELECT country, SUM(visitors) AS visitors FROM visit_stats WHERE day >= ? GROUP BY country ORDER BY visitors DESC LIMIT 15').bind(since),
      env.DB.prepare('SELECT COALESCE(SUM(views),0) AS n, COUNT(DISTINCT country) AS c FROM visit_stats'),
    ]);
    const data = {
      updatedAt: new Date(now).toISOString(),
      total: tot.results[0].n, totalViews: views.results[0].n, countriesAllTime: views.results[0].c,
      today: td.results[0],
      countries: cs.results.filter((r) => r.visitors > 0), // last 30 days
    };
    await env.DB.prepare("INSERT INTO cache (key, value, at) VALUES ('stats', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at").bind(JSON.stringify(data), now).run();
    return json(data, 200, { 'Cache-Control': 'public, max-age=120' });
  } catch (e) {
    return json({ total: 0, today: { visitors: 0, views: 0 }, countries: [] });
  }
}
