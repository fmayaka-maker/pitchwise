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

// minutes from now until the last of today's games should be over
function windowLeft(fixtures, now) {
  const ends = fixtures.filter((f) => !['FT', 'AET', 'PEN', 'PST', 'CANC', 'ABD', 'AWD', 'WO'].includes(f.status)).map((f) => new Date(f.kickoff).getTime() + 125 * 60e3);
  return ends.length ? Math.max(0, (Math.max(...ends) - now) / 60e3) : 0;
}
function isBusy(fixtures, now) {
  return fixtures.some((f) => LIVE.includes(f.status) || (f.status === 'NS' && new Date(f.kickoff) - now < 15 * 60e3 && now - new Date(f.kickoff) < 3 * 3600e3));
}

// This week's jackpot games (published by the robot in /data/jackpot.json). They are found in the
// day's fixture list by id when the robot has linked them, otherwise by team names and kick-off.
const norm = (t) => String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const STOP = new Set(['fc', 'cf', 'sc', 'ac', 'afc', 'kvc', 'vfl', 'vfb', 'ssc', 'cd', 'ud', 'rc', 'sv', 'us', 'as', 'ss', 'bc', 'sk', 'fk', 'club', 'de', 'the', '1', '04', '05', '91', '1907']);
const ALIAS = { 'vitoria sc': 'guimaraes', 'vitoria guimaraes': 'guimaraes', 'monchengladbach': 'gladbach', 'm gladbach': 'gladbach' };
const toks = (t) => { let n = norm(t); for (const [a, b] of Object.entries(ALIAS)) n = n.replace(a, b); return n.split(' ').filter((w) => w && !STOP.has(w)); };
function sameTeam(a, b) {
  const x = toks(a), y = toks(b);
  if (!x.length || !y.length) return false;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s.every((w) => l.some((v) => v === w || (w.length >= 5 && (v.startsWith(w) || w.startsWith(v)))));
}
const gameKey = (g) => norm(g.home) + '|' + norm(g.away);
async function jackpotGames(env, request) {
  try {
    const r = await env.ASSETS.fetch(new URL('/data/jackpot.json', request.url));
    if (!r.ok) return [];
    const d = await r.json();
    return (d.jackpots || []).flatMap((j) => j.games || []);
  } catch (e) { return []; }
}
function findJackpot(games, f) {
  return games.find((g) => (g.fixtureId && g.fixtureId === f.fixture.id) || (
    (!g.kickoff || Math.abs(new Date(f.fixture.date) - new Date(g.kickoff)) < 36 * 3600e3) && sameTeam(g.home, f.teams.home.name) && sameTeam(g.away, f.teams.away.name)));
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
  const budget = Number(env.LIVE_DAILY_BUDGET || 50);
  const apiDay = new Date(now).toISOString().slice(0, 10); // API-Football's allowance resets at 00:00 UTC
  // While games are on, the remaining requests are shared evenly over the rest of the day's games
  // (never more often than LIVE_TTL_MIN; on the free plan that works out at about every 6–12 minutes).
  // With no game on or about to start, check only every 3 hours.
  let usedNow = 0;
  try { usedNow = (await env.DB.prepare('SELECT used FROM api_budget WHERE day = ?').bind('utc:' + apiDay).first())?.used || 0; } catch (e) { /* first call */ }
  const left = Math.max(1, budget - usedNow - 2);
  const minTtl = Number(env.LIVE_TTL_MIN || 5);
  const ttl = data && isBusy(data.fixtures, now)
    ? Math.min(20, Math.max(minTtl, windowLeft(data.fixtures, now) / left)) * 60e3
    : 180 * 60e3;

  let live = 'ok';
  if (env.API_FOOTBALL_KEY && age > ttl) {
    live = 'stale';
    if (usedNow >= budget) live = 'budget';
    if (usedNow < budget) {
      try {
        await env.DB.prepare('INSERT INTO api_budget (day, used) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET used = used + 1').bind('utc:' + apiDay).run();
        const jpg = await jackpotGames(env, request);
        const r = await fetch(`https://v3.football.api-sports.io/fixtures?date=${day}&timezone=UTC`, { headers: { 'x-apisports-key': env.API_FOOTBALL_KEY } });
        const j = await r.json();
        if (r.ok && j.response && !(j.errors && Object.keys(j.errors).length)) {
          const fixtures = j.response.map((f) => ({ f, jg: jpg.length ? findJackpot(jpg, f) : null })).filter(({ f, jg }) => LEAGUES[f.league.id] || jg).map(({ f, jg }) => ({
            id: f.fixture.id, league: LEAGUES[f.league.id] || f.league.name, kickoff: f.fixture.date, home: f.teams.home.name, away: f.teams.away.name,
            status: f.fixture.status.short, elapsed: f.fixture.status.elapsed, hg: f.goals.home, ag: f.goals.away,
            ft: f.score?.fulltime?.home != null ? [f.score.fulltime.home, f.score.fulltime.away] : null, jk: jg ? gameKey(jg) : undefined,
          })).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
          data = { updatedAt: new Date(now).toISOString(), source: 'live', fixtures };
          live = 'ok';
          await env.DB.prepare('INSERT INTO cache (key, value, at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at').bind(key, JSON.stringify(data), now).run();
        } else live = (j.errors && (j.errors.requests || j.errors.rateLimit)) ? 'limit' : 'error';
      } catch (e) { live = 'error'; /* keep the last good answer */ }
    }
  }
  if (!data) return json({ error: 'no live scores yet' }, 404);
  return json({ ...data, live, nextInMin: Math.max(0, Math.round((ttl - (now - (cached ? cached.at : now))) / 60e3)) }, 200, { 'Cache-Control': 'public, max-age=60' });
}
