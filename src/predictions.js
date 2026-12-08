// Fixtures, predictions, odds and settlement.
// Live mode uses API-Football (https://www.api-football.com). Demo mode uses data/demo-fixtures.json.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const db = require('./db');

const API = 'https://v3.football.api-sports.io';
const MIN_CONFIDENCE = Number(process.env.MIN_CONFIDENCE || 45); // % — weaker calls are not published
const REQUEST_DELAY_MS = Number(process.env.REQUEST_DELAY_MS || 1200); // stay under the API's per-minute limit

const state = { upcoming: [], recent: [], updatedAt: null, source: config.demoMode ? 'demo' : 'api-football', error: null };
const predictionCache = new Map(); // fixtureId -> { at, probs, bookOdds }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoDate = (d) => d.toISOString().slice(0, 10);
const season = (d = new Date()) => (d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1);

async function api(pathname, params) {
  const url = new URL(API + pathname);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, { headers: { 'x-apisports-key': config.apiFootballKey } });
  if (!res.ok) throw new Error(`API-Football ${pathname} HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors && Object.keys(json.errors).length) throw new Error('API-Football: ' + JSON.stringify(json.errors));
  await sleep(REQUEST_DELAY_MS);
  return json.response || [];
}

const pct = (s) => Number(String(s || '0').replace('%', '')) || 0;

async function loadPrediction(fixtureId) {
  const hit = predictionCache.get(fixtureId);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit;
  const [p] = await api('/predictions', { fixture: fixtureId });
  const probs = p ? { home: pct(p.predictions.percent.home), draw: pct(p.predictions.percent.draw), away: pct(p.predictions.percent.away) } : null;
  let bookOdds = null;
  if (config.oddsEnabled) {
    try {
      const [o] = await api('/odds', { fixture: fixtureId, bookmaker: config.oddsBookmakerId });
      const bet = o?.bookmakers?.[0]?.bets?.find((b) => b.name === 'Match Winner');
      if (bet) {
        const v = (name) => Number(bet.values.find((x) => x.value === name)?.odd) || null;
        bookOdds = { home: v('Home'), draw: v('Draw'), away: v('Away') };
      }
    } catch (e) { /* odds are optional */ }
  }
  const entry = { at: Date.now(), probs, bookOdds };
  predictionCache.set(fixtureId, entry);
  return entry;
}

async function refreshLive() {
  const now = new Date();
  const to = new Date(now.getTime() + config.daysAhead * 864e5);
  const back = new Date(now.getTime() - 3 * 864e5);
  const upcoming = [];
  const recent = [];
  for (const lg of config.leagues) {
    const common = { league: lg.id, season: season(now), timezone: config.timezone };
    const next = await api('/fixtures', { ...common, from: isoDate(now), to: isoDate(to) });
    for (const f of next) {
      if (!['NS', 'TBD'].includes(f.fixture.status.short)) continue;
      upcoming.push({ id: f.fixture.id, league: lg.name, kickoff: f.fixture.date, home: f.teams.home.name, away: f.teams.away.name });
    }
    const done = await api('/fixtures', { ...common, from: isoDate(back), to: isoDate(now), status: 'FT-AET-PEN' });
    for (const f of done) {
      recent.push({ id: f.fixture.id, league: lg.name, date: f.fixture.date.slice(0, 10), home: f.teams.home.name, away: f.teams.away.name, hg: f.goals.home, ag: f.goals.away });
    }
  }
  upcoming.sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  for (const f of upcoming) {
    try {
      const p = await loadPrediction(f.id);
      f.probs = p.probs;
      f.bookOdds = p.bookOdds;
    } catch (e) { f.probs = null; }
  }
  recent.sort((a, b) => b.date.localeCompare(a.date));
  return { upcoming: upcoming.filter((f) => f.probs), recent };
}

function loadDemo() {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'demo-fixtures.json'), 'utf8'));
  return { upcoming: raw.upcoming, recent: raw.recent };
}

// Turn probabilities into a published pick
function toPick(f) {
  const { home, draw, away } = f.probs;
  const options = [
    { outcome: 'home', p: home, tip: `${f.home} to win` },
    { outcome: 'draw', p: draw, tip: 'Draw' },
    { outcome: 'away', p: away, tip: `${f.away} to win` },
  ].sort((a, b) => b.p - a.p);
  const best = options[0];
  if (best.p < MIN_CONFIDENCE) return null;
  const fairOdds = +(100 / best.p).toFixed(2);
  const bookOdds = f.bookOdds?.[best.outcome] || null;
  const doubleChance = best.outcome === 'draw' ? null : +(best.p + draw).toFixed(1);
  return {
    fixtureId: f.id, league: f.league, kickoff: f.kickoff, home: f.home, away: f.away,
    probs: f.probs, outcome: best.outcome, tip: best.tip, probability: best.p,
    fairOdds, bookOdds, odds: bookOdds || fairOdds,
    value: bookOdds ? +((best.p / 100) * bookOdds - 1).toFixed(3) : null,
    doubleChance: doubleChance && { tip: `${best.outcome === 'home' ? f.home : f.away} or draw`, probability: doubleChance, fairOdds: +(100 / doubleChance).toFixed(2) },
  };
}

const upsertPick = db.prepare(`
INSERT INTO picks (fixture_id, league, kickoff, home, away, outcome, tip, probability, odds)
VALUES (@fixtureId, @league, @kickoff, @home, @away, @outcome, @tip, @probability, @odds)
ON CONFLICT(fixture_id) DO UPDATE SET outcome=excluded.outcome, tip=excluded.tip, probability=excluded.probability,
  odds=excluded.odds, kickoff=excluded.kickoff
WHERE picks.result IS NULL AND picks.kickoff > datetime('now')`);

const settle = db.prepare(`UPDATE picks SET result=@result, home_goals=@hg, away_goals=@ag WHERE fixture_id=@id AND result IS NULL`);

function settleFinished(recent) {
  for (const r of recent) {
    if (r.id == null || r.hg == null) continue;
    const pick = db.prepare('SELECT outcome FROM picks WHERE fixture_id=?').get(r.id);
    if (!pick) continue;
    const actual = r.hg > r.ag ? 'home' : r.hg < r.ag ? 'away' : 'draw';
    settle.run({ id: r.id, result: actual === pick.outcome ? 'won' : 'lost', hg: r.hg, ag: r.ag });
  }
}

async function refresh() {
  try {
    const data = config.demoMode ? loadDemo() : await refreshLive();
    const picks = data.upcoming.map(toPick).filter(Boolean);
    if (!config.demoMode) {
      const tx = db.transaction((ps) => ps.forEach((p) => upsertPick.run(p)));
      tx(picks);
      settleFinished(data.recent);
    }
    state.upcoming = picks;
    state.recent = data.recent;
    state.updatedAt = new Date().toISOString();
    state.error = null;
    console.log(`[predictions] ${picks.length} picks, ${data.recent.length} recent results (${state.source})`);
  } catch (e) {
    state.error = e.message;
    console.error('[predictions] refresh failed:', e.message);
  }
}

// Pick of the Day: most likely outcome among the next 36h that still pays ≥ 1.45
function pickOfTheDay(picks) {
  const soon = picks.filter((p) => new Date(p.kickoff) - Date.now() < 36 * 3600e3);
  const pool = soon.length ? soon : picks;
  const decent = pool.filter((p) => p.odds >= 1.45);
  return (decent.length ? decent : pool).slice().sort((a, b) => b.probability - a.probability)[0] || null;
}

// Strip the prediction from locked picks so free users can't read it from the network tab
function lock(p) {
  return { fixtureId: p.fixtureId, league: p.league, kickoff: p.kickoff, home: p.home, away: p.away, locked: true };
}

function getPicks({ premium }) {
  const graceMs = 2 * 3600e3; // keep games visible until shortly after kick-off
  const picks = state.upcoming.filter((p) => new Date(p.kickoff).getTime() > Date.now() - graceMs);
  const potd = pickOfTheDay(picks);
  const freeIds = new Set();
  if (potd) freeIds.add(potd.fixtureId);
  picks.slice().sort((a, b) => b.probability - a.probability)
    .forEach((p) => { if (freeIds.size < config.freePicks) freeIds.add(p.fixtureId); });
  return {
    updatedAt: state.updatedAt, source: state.source, error: state.error,
    pickOfTheDay: potd,
    picks: picks.map((p) => (premium || freeIds.has(p.fixtureId) ? { ...p, free: freeIds.has(p.fixtureId) } : lock(p))),
  };
}

function getResults() {
  const settled = db.prepare(`SELECT * FROM picks WHERE result IS NOT NULL ORDER BY kickoff DESC LIMIT 50`).all();
  const all = db.prepare(`SELECT result, odds FROM picks WHERE result IS NOT NULL`).all();
  const won = all.filter((r) => r.result === 'won');
  const profit = won.reduce((s, r) => s + (r.odds - 1), 0) - (all.length - won.length); // 1 unit per pick
  return {
    record: { picks: all.length, won: won.length, hitRate: all.length ? Math.round((won.length / all.length) * 100) : null, profitUnits: +profit.toFixed(2) },
    settled, recent: state.recent.slice(0, 30),
  };
}

function start() {
  refresh();
  setInterval(refresh, config.refreshMinutes * 60e3);
}

module.exports = { start, refresh, getPicks, getResults, _toPick: toPick };
