// Live scores for today's games in our leagues, fetched by the site itself (no waiting for GitHub).
// One API-Football call refreshes all of today's games; the answer is cached in D1 and shared by
// every visitor: every 15 minutes while games are on, hourly otherwise, within a daily call budget.
import { json } from '../_lib.js';
import { wakeRobot } from '../_wake.js';

const LEAGUES = {
  2: 'Champions League', 39: 'Premier League', 140: 'LaLiga', 135: 'Serie A', 78: 'Bundesliga', 61: 'Ligue 1',
  3: 'Europa League', 848: 'Conference League', 40: 'Championship', 88: 'Eredivisie', 94: 'Primeira Liga',
  203: 'Süper Lig', 144: 'Belgian Pro League', 179: 'Scottish Premiership', 307: 'Saudi Pro League',
  262: 'Liga MX', 188: 'A-League', 45: 'FA Cup', 48: 'EFL Cup', 143: 'Copa del Rey', 137: 'Coppa Italia', 81: 'DFB-Pokal', 66: 'Coupe de France',
};
const LIVE = ['1H', 'HT', '2H', 'ET', 'BT', 'P', 'LIVE', 'INT'];
const TZ = 'Africa/Nairobi';

function isBusy(fixtures, now) {
  return fixtures.some((f) => LIVE.includes(f.status) || (f.status === 'NS' && new Date(f.kickoff) - now < 15 * 60e3 && now - new Date(f.kickoff) < 3 * 3600e3));
}

// fixture ids of this week's jackpot games (published by the robot in /data/jackpot.json)
async function jackpotIds(env, request) {
  try {
    const r = await env.ASSETS.fetch(new URL('/data/jackpot.json', request.url));
    if (!r.ok) return new Map();
    const d = await r.json();
    const m = new Map();
    for (const j of d.jackpots || []) for (const g of j.games || []) if (g.fixtureId) m.set(g.fixtureId, g.league || 'Jackpot');
    return m;
  } catch (e) { return new Map(); }
}

export async function onRequestGet({ env, waitUntil, request }) {
  waitUntil(wakeRobot(env).catch(() => {}));
  const now = Date.now();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const key = 'scores:' + day;
  let cached = null;
  try { cached = await env.DB.prepare('SELECT value, at FROM cache WHERE key = ?').bind(key).first(); } catch (e) { /* table not ready */ }
  let data = cached ? JSON.parse(cached.value) : null;
  const age = cached ? now - cached.at : Infinity;
  // during matches: LIVE_TTL_MIN (15 on the free API plan; set 1–2 on a paid plan for near-live scores)
  const ttl = data && isBusy(data.fixtures, now) ? Number(env.LIVE_TTL_MIN || 15) * 60e3 : 60 * 60e3;
  const budget = Number(env.LIVE_DAILY_BUDGET || 40);

  if (env.API_FOOTBALL_KEY && age > ttl) {
    const used = await env.DB.prepare('SELECT used FROM api_budget WHERE day = ?').bind(day).first().catch(() => null);
    if (!used || used.used < budget) {
      try {
        await env.DB.prepare('INSERT INTO api_budget (day, used) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET used = used + 1').bind(day).run();
        const jp = await jackpotIds(env, request);
        const r = await fetch(`https://v3.football.api-sports.io/fixtures?date=${day}&timezone=UTC`, { headers: { 'x-apisports-key': env.API_FOOTBALL_KEY } });
        const j = await r.json();
        if (r.ok && j.response && !(j.errors && Object.keys(j.errors).length)) {
          const fixtures = j.response.filter((f) => LEAGUES[f.league.id] || jp.has(f.fixture.id)).map((f) => ({
            id: f.fixture.id, league: LEAGUES[f.league.id] || jp.get(f.fixture.id), kickoff: f.fixture.date, home: f.teams.home.name, away: f.teams.away.name,
            status: f.fixture.status.short, elapsed: f.fixture.status.elapsed, hg: f.goals.home, ag: f.goals.away,
            ft: f.score?.fulltime?.home != null ? [f.score.fulltime.home, f.score.fulltime.away] : null, jackpot: jp.has(f.fixture.id) || undefined,
          })).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
          data = { updatedAt: new Date(now).toISOString(), source: 'live', fixtures };
          await env.DB.prepare('INSERT INTO cache (key, value, at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at').bind(key, JSON.stringify(data), now).run();
        }
      } catch (e) { /* keep the last good answer */ }
    }
  }
  if (!data) return json({ error: 'no live scores yet' }, 404);
  return json(data, 200, { 'Cache-Control': 'public, max-age=60' });
}
