// Refreshes the free website's data: site/data/picks.json and site/data/results.json.
// Runs in GitHub Actions on a schedule. With no API_FOOTBALL_KEY it keeps the saved real fixtures (demo).
// Premium tips are NEVER written to the public site before kick-off: locked picks carry teams and time only.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'site', 'data');
const HISTORY = path.join(ROOT, 'data', 'history.json'); // picks frozen at kick-off (public after kick-off)
const CACHE = path.join(ROOT, 'data', 'prediction-cache.json');
const KEY = (process.env.API_FOOTBALL_KEY || '').trim();
const FREE = Number(process.env.FREE_PICKS || 3);
const MIN = Number(process.env.MIN_CONFIDENCE || 45);
const DAYS_AHEAD = Number(process.env.DAYS_AHEAD || 5);
const RUN_EVERY_H = Number(process.env.RUN_EVERY_HOURS || 6);
const ODDS = process.env.ODDS_ENABLED === 'true';
const LEAGUES = { 2: 'Champions League', 39: 'Premier League', 140: 'LaLiga', 135: 'Serie A', 78: 'Bundesliga', 61: 'Ligue 1' };

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1) + '\n'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (d) => d.toISOString().slice(0, 10);
const pct = (s) => Number(String(s || '0').replace('%', '')) || 0;

let calls = 0;
async function api(p, params) {
  const url = new URL('https://v3.football.api-sports.io' + p);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, { headers: { 'x-apisports-key': KEY } });
  calls++;
  if (!res.ok) throw new Error(`${p} HTTP ${res.status}`);
  const j = await res.json();
  if (j.errors && Object.keys(j.errors).length) throw new Error(p + ' ' + JSON.stringify(j.errors));
  await sleep(Number(process.env.REQUEST_DELAY_MS || 6500)); // free plan: 10 requests a minute
  return j.response || [];
}

async function live() {
  const now = new Date();
  const upcoming = [], recent = [];
  // One call per date covers every league (keeps within the free plan's 100 calls a day)
  for (let i = -2; i <= DAYS_AHEAD; i++) {
    const d = new Date(now.getTime() + i * 864e5);
    for (const f of await api('/fixtures', { date: day(d), timezone: 'UTC' })) {
      const league = LEAGUES[f.league.id];
      if (!league) continue;
      const s = f.fixture.status.short;
      if (['NS', 'TBD'].includes(s) && new Date(f.fixture.date) > now) upcoming.push({ id: f.fixture.id, league, kickoff: f.fixture.date, home: f.teams.home.name, away: f.teams.away.name });
      if (['FT', 'AET', 'PEN'].includes(s)) recent.push({ id: f.fixture.id, league, date: f.fixture.date.slice(0, 10), home: f.teams.home.name, away: f.teams.away.name, hg: f.goals.home, ag: f.goals.away });
    }
  }
  const cache = read(CACHE, {});
  for (const f of upcoming) {
    const c = cache[f.id];
    const soon = new Date(f.kickoff) - now < 8 * 3600e3;
    if (!c || Date.now() - c.at > (soon ? 5 : 24) * 3600e3) {
      try {
        const [p] = await api('/predictions', { fixture: f.id });
        const entry = { at: Date.now(), probs: p ? { home: pct(p.predictions.percent.home), draw: pct(p.predictions.percent.draw), away: pct(p.predictions.percent.away) } : null, bookOdds: null };
        if (ODDS) {
          try {
            const [o] = await api('/odds', { fixture: f.id, bookmaker: process.env.ODDS_BOOKMAKER_ID || '8' });
            const bet = o?.bookmakers?.[0]?.bets?.find((b) => b.name === 'Match Winner');
            if (bet) { const v = (n) => Number(bet.values.find((x) => x.value === n)?.odd) || null; entry.bookOdds = { home: v('Home'), draw: v('Draw'), away: v('Away') }; }
          } catch (e) { /* optional */ }
        }
        cache[f.id] = entry;
      } catch (e) { console.warn('prediction failed', f.id, e.message); }
    }
    f.probs = cache[f.id]?.probs;
    f.bookOdds = cache[f.id]?.bookOdds;
  }
  // forget cache entries for games already played
  for (const id of Object.keys(cache)) if (!upcoming.find((f) => String(f.id) === id)) delete cache[id];
  write(CACHE, cache);
  recent.sort((a, b) => b.date.localeCompare(a.date));
  return { upcoming: upcoming.filter((f) => f.probs), recent, source: 'live' };
}

function demo() {
  const d = read(path.join(ROOT, 'data', 'demo-fixtures.json'), { upcoming: [], recent: [] });
  return { upcoming: d.upcoming.filter((f) => new Date(f.kickoff) > Date.now() - 2 * 3600e3), recent: d.recent, source: 'demo' };
}

function toPick(f) {
  const { home, draw, away } = f.probs;
  const o = [{ outcome: 'home', p: home, tip: `${f.home} to win` }, { outcome: 'draw', p: draw, tip: 'Draw' }, { outcome: 'away', p: away, tip: `${f.away} to win` }].sort((a, b) => b.p - a.p);
  const b = o[0];
  if (b.p < MIN) return null;
  const fairOdds = +(100 / b.p).toFixed(2);
  const bookOdds = f.bookOdds?.[b.outcome] || null;
  const dc = b.outcome === 'draw' ? null : +(b.p + draw).toFixed(1);
  return {
    fixtureId: f.id, league: f.league, kickoff: f.kickoff, home: f.home, away: f.away, probs: f.probs,
    outcome: b.outcome, tip: b.tip, probability: b.p, fairOdds, bookOdds, odds: bookOdds || fairOdds,
    value: bookOdds ? +((b.p / 100) * bookOdds - 1).toFixed(3) : null,
    doubleChance: dc && { tip: `${b.outcome === 'home' ? f.home : f.away} or draw`, probability: dc, fairOdds: +(100 / dc).toFixed(2) },
  };
}

(async () => {
  let data;
  try { data = KEY ? await live() : demo(); }
  catch (e) { console.error('Live update failed, keeping current site data:', e.message); process.exit(0); }

  const now = Date.now();
  const picks = data.upcoming.map(toPick).filter(Boolean).sort((a, b) => a.kickoff.localeCompare(b.kickoff));

  // Pick of the Day + free picks
  const soon = picks.filter((p) => new Date(p.kickoff) - now < 36 * 3600e3);
  const pool = soon.length ? soon : picks;
  const decent = pool.filter((p) => p.odds >= 1.45);
  const potd = (decent.length ? decent : pool).slice().sort((a, b) => b.probability - a.probability)[0] || null;
  const free = new Set(potd ? [potd.fixtureId] : []);
  picks.slice().sort((a, b) => b.probability - a.probability).forEach((p) => { if (free.size < FREE) free.add(p.fixtureId); });

  // Track record: freeze every pick that kicks off before the next run, then settle finished games
  const history = read(HISTORY, []);
  if (data.source === 'live') {
    for (const p of picks) {
      if (new Date(p.kickoff) - now <= (RUN_EVERY_H + 1) * 3600e3 && !history.find((h) => h.fixtureId === p.fixtureId)) {
        history.push({ fixtureId: p.fixtureId, league: p.league, kickoff: p.kickoff, home: p.home, away: p.away, outcome: p.outcome, tip: p.tip, probability: p.probability, odds: p.odds, result: null });
      }
    }
    for (const r of data.recent) {
      const h = history.find((x) => x.fixtureId === r.id && !x.result);
      if (!h || r.hg == null) continue;
      const actual = r.hg > r.ag ? 'home' : r.hg < r.ag ? 'away' : 'draw';
      Object.assign(h, { result: actual === h.outcome ? 'won' : 'lost', home_goals: r.hg, away_goals: r.ag });
    }
    write(HISTORY, history);
  }
  const settled = history.filter((h) => h.result).sort((a, b) => b.kickoff.localeCompare(a.kickoff));
  const won = settled.filter((h) => h.result === 'won');
  const profit = won.reduce((s, h) => s + (h.odds - 1), 0) - (settled.length - won.length);

  write(path.join(OUT, 'picks.json'), {
    updatedAt: new Date().toISOString(), source: data.source, error: null, pickOfTheDay: potd,
    picks: picks.map((p) => (free.has(p.fixtureId) ? { ...p, free: true } : { fixtureId: p.fixtureId, league: p.league, kickoff: p.kickoff, home: p.home, away: p.away, locked: true })),
  });
  write(path.join(OUT, 'results.json'), {
    record: { picks: settled.length, won: won.length, hitRate: settled.length ? Math.round((won.length / settled.length) * 100) : null, profitUnits: +profit.toFixed(2) },
    settled: settled.slice(0, 50), recent: data.recent.slice(0, 40),
  });
  console.log(`${data.source}: ${picks.length} picks (${free.size} free), ${settled.length} settled, ${calls} API calls`);
})();
