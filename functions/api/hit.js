// Counts a visit anonymously: the visitor's country (from Cloudflare) and a random browser id, stored hashed.
// No IP address, name or other personal data is kept.
import { json } from '../_lib.js';

const BOT = /bot|crawl|spider|slurp|facebookexternalhit|preview|monitor|headless|lighthouse|curl|wget|python|axios/i;

async function sha(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('pitchwise-visit:' + s));
  return [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost({ env, request }) {
  if (!env.DB || BOT.test(request.headers.get('User-Agent') || '')) return json({ ok: true });
  const body = await request.json().catch(() => ({}));
  const raw = String(body.vid || '');
  if (!/^[a-z0-9]{16,40}$/.test(raw)) return json({ ok: false }, 400);
  const vid = await sha(raw);
  const cc = /^[A-Z]{2}$/.test(request.cf?.country || '') ? request.cf.country : 'XX';
  const day = new Date().toISOString().slice(0, 10);
  try {
    const first = await env.DB.prepare('INSERT OR IGNORE INTO visit_days (day, vid) VALUES (?, ?)').bind(day, vid).run();
    const newToday = first.meta.changes === 1 ? 1 : 0;
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO visitors (vid, first_day, country) VALUES (?, ?, ?)').bind(vid, day, cc),
      env.DB.prepare('INSERT INTO visit_stats (day, country, views, visitors) VALUES (?, ?, 1, ?) ON CONFLICT(day, country) DO UPDATE SET views = views + 1, visitors = visitors + excluded.visitors').bind(day, cc, newToday),
    ]);
  } catch (e) { /* tables not ready yet */ }
  return json({ ok: true });
}
