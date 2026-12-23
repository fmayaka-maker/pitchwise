// Refreshes the free website's data (site/data/*.json). Runs in GitHub Actions every 15 minutes.
//  - Full refresh (fixtures + predictions) every 6 hours.
//  - In between, if a game on the free slip is under way, one cheap API call updates its score and
//    marks it ✓ or ✗ as soon as the result is in.
// Free offer: a 4-game slip with total odds of about 5. Premium tips are never published before kick-off.
const fs = require('fs');
const path = require('path');
const { priceMarkets, settle, collectBookOdds } = require('./markets');
const MODEL = require('./model');
const BACKUP = require('./backup-feed');
const JACKPOT = require('./jackpot');
let MODELS = {};

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'site', 'data');
const STATE = path.join(ROOT, 'data', 'state.json'); // private: prediction cache, track record, timers
const KEY = (process.env.API_FOOTBALL_KEY || '').trim();
const FORCE = process.env.FORCE_FULL === 'true';
const MIN = Number(process.env.MIN_CONFIDENCE || 45);
const DAYS_AHEAD = Number(process.env.DAYS_AHEAD || 5);
const FULL_EVERY_H = Number(process.env.FULL_EVERY_HOURS || 6);
const SLIP_LEGS = Number(process.env.SLIP_LEGS || 4);
const SLIP_TARGET = Number(process.env.SLIP_TARGET_ODDS || 5);
const SAFE_MIN = Number(process.env.SAFE_MIN_CHANCE || 62); // every free leg must be at least this likely, %
const ODDS = process.env.ODDS_ENABLED !== 'false'; // bookmaker odds on by default
const LEAGUES = {
  // top tier (most reliable markets)
  2: 'Champions League', 39: 'Premier League', 140: 'LaLiga', 135: 'Serie A', 78: 'Bundesliga', 61: 'Ligue 1',
  // so there are games every day, midweek included
  3: 'Europa League', 848: 'Conference League', 40: 'Championship', 88: 'Eredivisie', 94: 'Primeira Liga',
  203: 'Süper Lig', 144: 'Belgian Pro League', 179: 'Scottish Premiership', 307: 'Saudi Pro League',
  262: 'Liga MX', 188: 'A-League', 45: 'FA Cup', 48: 'EFL Cup', 143: 'Copa del Rey', 137: 'Coppa Italia', 81: 'DFB-Pokal', 66: 'Coupe de France',
};
// order in which predictions are fetched when the daily API budget is tight
const TIER = [2, 39, 140, 135, 78, 61, 3, 848, 48, 143, 137, 81, 45, 66, 40, 88, 94, 203, 179, 144, 307, 262, 188];
const leagueRank = (name) => { const id = Object.keys(LEAGUES).find((k) => LEAGUES[k] === name); const i = TIER.indexOf(Number(id)); return i < 0 ? 99 : i; };
const LIVE = ['1H', 'HT', '2H', 'ET', 'BT', 'P', 'LIVE', 'INT'];
const DONE = ['FT', 'AET', 'PEN'];
const VOID = ['PST', 'CANC', 'ABD', 'AWD', 'WO'];

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1) + '\n'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (d) => d.toISOString().slice(0, 10);
const pct = (s) => Number(String(s || '0').replace('%', '')) || 0;
const scoreRow = (f, league) => ({ id: f.fixture.id, league, kickoff: f.fixture.date, home: f.teams.home.name, away: f.teams.away.name, status: f.fixture.status.short, elapsed: f.fixture.status.elapsed, hg: f.goals.home, ag: f.goals.away, ft: f.score?.fulltime?.home != null ? [f.score.fulltime.home, f.score.fulltime.away] : null });
const DAY_TZ = process.env.DAY_TIMEZONE || 'Africa/Nairobi';
const dayOf = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: DAY_TZ }).format(new Date(iso));
const outcomeOf = (hg, ag) => (hg > ag ? 'home' : hg < ag ? 'away' : 'draw');

let calls = 0;
// API-Football free plan: 100 calls a day, dates from yesterday to tomorrow, no 'ids' lookups.
const DAILY_BUDGET = Number(process.env.API_DAILY_BUDGET || 45); // the rest is kept for the site's live scores
let budget = { day: '', used: 0 };
const spare = () => DAILY_BUDGET - budget.used;
async function api(p, params) {
  const today = new Date().toISOString().slice(0, 10);
  if (budget.day !== today) budget = { day: today, used: 0 };
  if (budget.used >= DAILY_BUDGET) throw new Error('daily API budget used up');
  budget.used++;
  const url = new URL('https://v3.football.api-sports.io' + p);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  let res = await fetch(url, { headers: { 'x-apisports-key': KEY } });
  if (res.status >= 500) { await sleep(8000); res = await fetch(url, { headers: { 'x-apisports-key': KEY } }); budget.used++; } // one retry on a server hiccup
  calls++;
  if (!res.ok) throw new Error(`${p} HTTP ${res.status}`);
  const j = await res.json();
  if (j.errors && Object.keys(j.errors).length) throw new Error(p + ' ' + JSON.stringify(j.errors));
  await sleep(Number(process.env.REQUEST_DELAY_MS || 6500)); // free plan: 10 requests a minute
  return j.response || [];
}

// ---------- fixtures + predictions ----------
async function liveData(state) {
  const now = new Date();
  const upcoming = [], recent = [], all = [];
  // jackpot games can be in any competition: find their fixtures in the same daily lists (no extra calls)
  const jpGames = JACKPOT.parseList(JACKPOT.readList(path.join(__dirname, '..', 'jackpot.txt'))).flatMap((j) => j.games);
  state.jpFix = state.jpFix || {};
  for (let i = -1; i <= DAYS_AHEAD; i++) { // one call per date covers all leagues
    let list = [];
    try { list = await api('/fixtures', { date: day(new Date(now.getTime() + i * 864e5)), timezone: 'UTC' }); }
    catch (e) { if (/Free plans|plan/i.test(e.message) && i !== 0) { console.log('skip date (plan limit):', i); continue; } throw e; }
    for (const f of list) {
      for (const g of jpGames) {
        if (g.kickoff && Math.abs(new Date(f.fixture.date) - new Date(g.kickoff)) > 36 * 3600e3) continue;
        if (MODEL.matchTeam(g.home, [f.teams.home.name]) && MODEL.matchTeam(g.away, [f.teams.away.name]))
          state.jpFix[JACKPOT.gameKey(g)] = scoreRow(f, f.league.name + (f.league.country && f.league.country !== 'World' ? ' · ' + f.league.country : ''));
      }
      const league = LEAGUES[f.league.id];
      if (!league) continue;
      const s = f.fixture.status.short;
      all.push(scoreRow(f, league));
      if (['NS', 'TBD'].includes(s) && new Date(f.fixture.date) > now) upcoming.push({ id: f.fixture.id, league, kickoff: f.fixture.date, home: f.teams.home.name, away: f.teams.away.name });
      const ft = f.score?.fulltime, reg = ['AET', 'PEN'].includes(s) && ft?.home != null;
      if (DONE.includes(s)) recent.push({ id: f.fixture.id, league, date: f.fixture.date.slice(0, 10), home: f.teams.home.name, away: f.teams.away.name, hg: reg ? ft.home : f.goals.home, ag: reg ? ft.away : f.goals.away });
    }
  }
  const cache = state.cache || {};
  upcoming.sort((a, b) => a.kickoff.slice(0, 10).localeCompare(b.kickoff.slice(0, 10)) || leagueRank(a.league) - leagueRank(b.league));
  for (const f of upcoming) {
    const c = cache[f.id];
    const soon = new Date(f.kickoff) - now < 8 * 3600e3;
    if ((!c || Date.now() - c.at > 24 * 3600e3) && spare() > 4) {
      try {
        const [p] = await api('/predictions', { fixture: f.id });
        const entry = { at: Date.now(), probs: p ? { home: pct(p.predictions.percent.home), draw: pct(p.predictions.percent.draw), away: pct(p.predictions.percent.away) } : null, bookOdds: null, research: p ? researchFrom(p, f) : null };
        if (ODDS && spare() > 15) {
          try {
            const [o] = await api('/odds', { fixture: f.id }); // every bookmaker in one call
            if (o?.bookmakers?.length) entry.bookOdds = collectBookOdds(o.bookmakers);
          } catch (e) { /* optional */ }
        }
        cache[f.id] = entry;
      } catch (e) { console.warn('prediction failed', f.id, e.message); }
    }
    f.probs = cache[f.id]?.probs;
    f.bookOdds = cache[f.id]?.bookOdds;
    f.research = cache[f.id]?.research || null;
  }
  for (const id of Object.keys(cache)) if (!upcoming.find((f) => String(f.id) === id)) delete cache[id];
  state.cache = cache;
  recent.sort((a, b) => b.date.localeCompare(a.date));
  return { upcoming: upcoming.filter((f) => f.probs), recent, all, source: 'live' };
}

// ---------- research: form, head-to-head and injuries ----------
// From the provider's prediction: each team's last five league results and the last six meetings.
function researchFrom(p, f) {
  const form = (t) => String(t?.league?.form || '').slice(-5) || null;
  const h2h = (p.h2h || []).filter((m) => m.goals?.home != null).sort((a, b) => String(b.fixture?.date).localeCompare(String(a.fixture?.date))).slice(0, 6);
  const homeId = p.teams?.home?.id;
  let w = 0, d = 0, l = 0;
  const last = [];
  for (const m of h2h) {
    const hg = m.goals.home, ag = m.goals.away;
    const ourHome = m.teams.home.id === homeId;
    const gf = ourHome ? hg : ag, ga = ourHome ? ag : hg;
    if (gf > ga) w++; else if (gf === ga) d++; else l++;
    if (last.length < 3) last.push(`${m.teams.home.name} ${hg}-${ag} ${m.teams.away.name} (${String(m.fixture.date).slice(0, 4)})`);
  }
  return { formH: form(p.teams?.home), formA: form(p.teams?.away), h2h: h2h.length ? { n: h2h.length, w, d, l, last } : null, advice: p.predictions?.advice || null };
}
// Injuries and suspensions for the strongest candidate games (one request per game, kept 12 hours).
async function fetchInjuries(state, picks) {
  state.inj = state.inj || {};
  const now = Date.now();
  for (const id of Object.keys(state.inj)) if (now - state.inj[id].at > 3 * 864e5) delete state.inj[id];
  const max = Number(process.env.INJURY_CHECKS || 8);
  const cands = picks.filter((g) => new Date(g.kickoff) - now > 30 * 60e3 && new Date(g.kickoff) - now < 40 * 3600e3)
    .map((g) => ({ g, best: Math.max(...g.markets.filter((m) => m.odds >= 1.2 && (m.agree || !g.oursBacked)).map((m) => m.probability), 0) }))
    .filter((x) => x.best >= 64).sort((a, b) => b.best - a.best).slice(0, max * 2);
  let n = 0;
  for (const { g } of cands) {
    const c = state.inj[g.fixtureId];
    if (c && now - c.at < 12 * 3600e3) continue;
    if (n >= max || spare() < 3) break;
    try {
      const rows = await api('/injuries', { fixture: g.fixtureId });
      const side = (name) => rows.filter((r) => r.team?.name === name).map((r) => ({ name: r.player?.name, reason: r.player?.reason, type: r.player?.type }));
      state.inj[g.fixtureId] = { at: now, home: side(g.home), away: side(g.away) };
      n++;
    } catch (e) { console.warn('injuries failed', g.fixtureId, e.message); break; }
  }
  for (const g of picks) g.injuries = state.inj[g.fixtureId] || null;
  return n;
}
const HOME_SIDE = /^(1|1X|DNB1|H0\.5|H1\.5|1&O1\.5|1X&U3\.5)$/, AWAY_SIDE = /^(2|X2|DNB2|A0\.5|A1\.5|2&O1\.5|X2&U3\.5)$/;
// Checks a selection against form, head-to-head and injuries. Returns { ok, score, lines }.
// ok = false means a professional tipster would leave it out of a premium slip.
function researchCheck(g, m) {
  const r = g.research || {}, inj = g.injuries;
  const side = HOME_SIDE.test(m.code) ? 'home' : AWAY_SIDE.test(m.code) ? 'away' : null;
  const lines = [];
  let ok = true, score = 0;
  const wins = (f) => (f ? [...f].filter((c) => c === 'W').length : null);
  const losses = (f) => (f ? [...f].filter((c) => c === 'L').length : null);
  if (r.formH || r.formA) {
    lines.push(`Recent form (last 5): ${g.home} ${r.formH || '–'} · ${g.away} ${r.formA || '–'}`);
    if (side) {
      const mine = side === 'home' ? r.formH : r.formA, theirs = side === 'home' ? r.formA : r.formH;
      if (mine && wins(mine) <= 1 && losses(mine) >= 3) ok = false; // backed team in a bad run
      score += ((wins(mine) ?? 2) - (wins(theirs) ?? 2)) * 0.01;
    }
  }
  if (r.h2h) {
    const { n, w, d, l } = r.h2h;
    lines.push(`Head-to-head (last ${n}): ${g.home} ${w} won · ${d} drawn · ${l} lost` + (r.h2h.last?.length ? ` — latest ${r.h2h.last[0]}` : ''));
    if (side) {
      const [mw, ml] = side === 'home' ? [w, l] : [l, w];
      if (n >= 4 && ml >= Math.ceil(n * 0.66) && mw === 0) ok = false; // backed team keeps losing this fixture
      score += (mw - ml) * 0.006;
    }
  }
  if (inj) {
    const out = (a) => a.filter((p) => p.type === 'Missing Fixture');
    const hOut = out(inj.home), aOut = out(inj.away);
    const fmt = (team, a) => `${team} ${a.length ? a.length + ' out (' + a.slice(0, 3).map((p) => p.name + (p.reason ? ' – ' + p.reason.toLowerCase() : '')).join(', ') + (a.length > 3 ? ', …' : '') + ')' : 'none out'}`;
    lines.push(`Injuries & suspensions: ${fmt(g.home, hOut)} · ${fmt(g.away, aOut)}`);
    if (side) {
      const mine = side === 'home' ? hOut.length : aOut.length, theirs = side === 'home' ? aOut.length : hOut.length;
      if (mine >= 5 && mine - theirs >= 3) ok = false; // badly weakened side
      score += (theirs - mine) * 0.004;
    }
  }
  return { ok, score, lines, checked: !!(r.formH || r.h2h || inj) };
}

function demoData() {
  const d = read(path.join(ROOT, 'data', 'demo-fixtures.json'), { upcoming: [], recent: [] });
  return { upcoming: d.upcoming.filter((f) => new Date(f.kickoff) > Date.now()), recent: d.recent, source: 'demo' };
}

function toPick(f) {
  const ours = MODEL.predict(MODELS, f.league, f.home, f.away);
  const { xg, markets, probs, marketBacked, oursBacked } = priceMarkets(f, f.bookOdds || {}, ours);
  // Main tip: the best bookmaker value if we have odds, otherwise the likeliest market that still pays 1.30+
  const playable = markets.filter((m) => m.odds >= 1.3 && m.probability >= MIN && (m.agree || !oursBacked));
  if (!playable.length) return null;
  const withValue = playable.filter((m) => m.value != null && m.value > 0.03);
  const main = (withValue.length ? withValue.sort((a, b) => b.value - a.value) : playable.sort((a, b) => b.probability - a.probability))[0];
  return {
    fixtureId: f.id, league: f.league, kickoff: f.kickoff, home: f.home, away: f.away, probs, xg, marketBacked, oursBacked, ours, research: f.research || null,
    code: main.code, market: main.group, tip: main.label, probability: main.probability,
    fairOdds: main.fairOdds, bookOdds: main.bookOdds, bestBook: main.bestBook, books: main.books, alts: alternativesFor(markets, main), why: whyText({ home: f.home, away: f.away, ours }, main), odds: main.odds, value: main.value, markets,
  };
}

// Alternative bets for a chosen market: a safer option, a bigger-odds option and a goals option
// Plain-language reasons behind a pick, from the model's numbers and the teams' records
function whyText(g, m) {
  const o = g.ours, out = [];
  if (o) {
    out.push(`Our ratings: ${g.home} ${o.lh.toFixed(1)} – ${o.la.toFixed(1)} ${g.away} expected goals`);
    const H = o.home, A = o.away;
    if (H.form || A.form) out.push(`Form (last 5): ${g.home} ${H.form || '–'} · ${g.away} ${A.form || '–'}`);
    const team = /^(1|1X|DNB1|H0\.5|H1\.5|1&O1\.5|1X&U3\.5)$/.test(m.code) ? 'home' : /^(2|X2|DNB2|A0\.5|A1\.5|2&O1\.5|X2&U3\.5)$/.test(m.code) ? 'away' : null;
    if (team === 'home' && H.homeGames) out.push(`${g.home} at home: ${H.homeGF} scored, ${H.homeGA} conceded per game; scored in ${H.homeScored} of ${H.homeGames}`);
    if (team === 'away' && A.awayGames) out.push(`${g.away} away: ${A.awayGF} scored, ${A.awayGA} conceded per game; scored in ${A.awayScored} of ${A.awayGames}`);
    if (!team && H.homeGames && A.awayGames) out.push(`Goals per game: ${g.home} at home ${(H.homeGF + H.homeGA).toFixed(1)} · ${g.away} away ${(A.awayGF + A.awayGA).toFixed(1)}`);
    if (o.cross) out.push('Teams from different leagues: league strength adjusted, so our ratings count for less');
  }
  const views = [m.pOurs != null ? `our model ${Math.round(m.pOurs)}%` : null, m.pMarket != null ? `bookmakers ${Math.round(m.pMarket)}%` : null, `data provider ${Math.round(m.pApi)}%`].filter(Boolean);
  out.push(views.length === 1 ? `Based on the data provider's view only (${views[0].replace('data provider ', '')}) — our ratings don't cover this competition yet` : `${m.agree ? 'All views agree' : 'Views differ'}: ${views.join(' · ')}`);
  return out;
}

function alternativesFor(markets, main) {
  const others = markets.filter((m) => m.code !== main.code);
  const out = [];
  const safer = others.filter((m) => m.probability >= main.probability + 3 && m.odds >= 1.05).sort((a, b) => b.odds - a.odds)[0];
  if (safer) out.push({ kind: 'Safer', ...pickFields(safer) });
  const bigger = others.filter((m) => m.odds >= main.odds * 1.3 && m.odds <= 3.6 && m.probability >= 30).sort((a, b) => b.probability - a.probability)[0];
  if (bigger) out.push({ kind: 'Bigger odds', ...pickFields(bigger) });
  const goals = others.filter((m) => ['Total goals', 'Both teams to score', 'Team goals'].includes(m.group) && m.group !== main.group && m.odds >= 1.15 && !out.find((o) => o.code === m.code)).sort((a, b) => b.probability - a.probability)[0];
  if (goals) out.push({ kind: 'Goals market', ...pickFields(goals) });
  return out;
}
const pickFields = (m) => ({ code: m.code, group: m.group, label: m.label, probability: m.probability, odds: m.odds, bestBook: m.bestBook || null });

// ---------- the free slip ----------
// 4 games, total odds as close as possible to the target (just above it), preferring games that
// finish soonest and the most even legs (no single long shot).
function buildSlip(picks, LEGS = SLIP_LEGS) {
  const now = Date.now();
  for (const hours of [30, 54, 78, 200]) {
    const games = picks.filter((p) => new Date(p.kickoff) - now > 20 * 60e3 && new Date(p.kickoff) - now < hours * 3600e3).slice(0, 14);
    // options per game, from any market, priced between 1.20 and 2.30
    const pool = [];
    for (const g of games) {
      // the best option in each odds band, so the slip can reach the target without long shots
      for (const [lo, hi] of [[1.2, 1.42], [1.42, 1.65], [1.65, 1.95], [1.95, 2.3]]) {
        const m = g.markets.filter((x) => x.odds >= lo && x.odds < hi && x.probability >= 43)
          .sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || b.probability - a.probability)[0];
        if (m) pool.push({ g, m });
        const w = g.markets.filter((x) => WIN.has(x.code) && x.odds >= lo && x.odds < hi && x.probability >= 45 && (x.agree || !g.oursBacked)).sort((a, b) => b.probability - a.probability)[0];
        if (w && w !== m) pool.push({ g, m: w });
      }
    }
    capPool(pool, 40);
    if (new Set(pool.map((x) => x.g.fixtureId)).size < LEGS) continue;
    const bestBy = [];
    const pick = (start, chosen, prod, used) => {
      if (chosen.length === LEGS) {
        const miss = prod >= SLIP_TARGET ? prod - SLIP_TARGET : (SLIP_TARGET - prod) * 1.5;
        const odds = chosen.map((c) => c.m.odds);
        const spread = Math.max(...odds) - Math.min(...odds);
        const groups = new Set(chosen.map((c) => c.m.group)).size; // mix of markets
        const value = chosen.reduce((s, c) => s + (c.m.value || 0), 0);
        const wins = chosen.filter(isWin).length;
        
        const score = miss + spread * 0.12 - groups * 0.03 - value * 0.5 - wins * 0.08;
        if (!bestBy[wins] || score < bestBy[wins].score) bestBy[wins] = { score, chosen: chosen.slice(), prod };
        return;
      }
      for (let i = start; i < pool.length; i++) {
        if (used.has(pool[i].g.fixtureId)) continue;
        used.add(pool[i].g.fixtureId); chosen.push(pool[i]);
        pick(i + 1, chosen, prod * pool[i].m.odds, used);
        chosen.pop(); used.delete(pool[i].g.fixtureId);
      }
    };
    pick(0, [], 1, new Set());
    const best = pickByWins(bestBy, winTarget(LEGS), (b) => Math.abs(b.prod - SLIP_TARGET) < SLIP_TARGET * 0.12);
    if (best) return makeSlip(best.chosen, 'value');
  }
  return null;
}

// FREE "safe" slip: 4 different games, steadiest markets only, total odds between SAFE_MIN_ODDS and
// SAFE_MAX_ODDS (default 3–4). Among all combinations in that range we take the one with the highest
// chance that all 4 win (market-backed chances preferred). Every leg must be at least SAFE_MIN % likely.
// Most punters want straight wins: slips are built mostly from "Team to win" legs, mixed with a few steadier markets.
const WIN = new Set(['1', '2']);
// keep the strongest options (wins kept first among near-equals) so 5-game searches stay quick
function capPool(pool, n) {
  if (pool.length <= n) return;
  pool.sort((a, b) => (b.m.probability + (WIN.has(b.m.code) ? 6 : 0)) - (a.m.probability + (WIN.has(a.m.code) ? 6 : 0)));
  pool.length = n;
}
const WIN_SHARE = Number(process.env.WIN_SHARE || 0.7);
const winTarget = (legs) => (legs <= 2 ? 1 : Math.ceil(legs * WIN_SHARE));
const isWin = (x) => WIN.has(x.m.code);
const SAFE_MARKETS = new Set(['1', '2', '1X', 'X2', 'DNB1', 'DNB2', 'O1.5', 'U3.5', 'H0.5', 'A0.5', '12', 'O2.5', 'GG']);
const SAFE_LO = Number(process.env.SAFE_MIN_ODDS || 3), SAFE_HI = Number(process.env.SAFE_MAX_ODDS || 4);
function buildSafeSlip(picks, LEGS = SLIP_LEGS) {
  const now = Date.now();
  for (const hours of [30, 54, 78, 200]) {
    const games = picks.filter((p) => new Date(p.kickoff) - now > 20 * 60e3 && new Date(p.kickoff) - now < hours * 3600e3).slice(0, 18);
    const pool = [];
    for (const g of games) {
      g.markets.filter((m) => SAFE_MARKETS.has(m.code) && m.probability >= SAFE_MIN && m.odds >= 1.15 && m.odds <= 1.9 && (m.agree || !g.oursBacked))
        .sort((a, b) => b.probability - a.probability).slice(0, 3)
        .forEach((m) => pool.push({ g, m }));
      const w = g.markets.filter((m) => WIN.has(m.code) && m.probability >= Math.max(SAFE_MIN, 64) && m.odds >= 1.15 && m.odds <= 1.9 && (m.agree || !g.oursBacked)).sort((a, b) => b.probability - a.probability)[0];
      if (w && !pool.some((x) => x.g === g && x.m.code === w.code)) pool.push({ g, m: w });
    }
    capPool(pool, 38);
    if (new Set(pool.map((x) => x.g.fixtureId)).size < LEGS) continue;
    const bestBy = [];
    const walk = (start, chosen, prod, logp, used) => {
      if (prod > SAFE_HI * 1.02) return;
      if (chosen.length === LEGS) {
        const inRange = prod >= SAFE_LO && prod <= SAFE_HI;
        const backed = chosen.filter((c) => c.m.pMarket != null).length + chosen.filter((c) => c.m.pOurs != null).length * 0.7;
        const leagues = new Set(chosen.map((c) => c.g.league)).size;
        const wins = chosen.filter(isWin).length;
        
        const score = (inRange ? 0 : 10 + Math.abs(prod - SAFE_LO)) - logp - backed * 0.02 - leagues * 0.01 - wins * 0.05;
        if (!bestBy[wins] || score < bestBy[wins].score) bestBy[wins] = { score, chosen: chosen.slice(), prod };
        return;
      }
      for (let i = start; i < pool.length; i++) {
        if (used.has(pool[i].g.fixtureId)) continue;
        used.add(pool[i].g.fixtureId); chosen.push(pool[i]);
        walk(i + 1, chosen, prod * pool[i].m.odds, logp + Math.log(pool[i].m.probability / 100), used);
        chosen.pop(); used.delete(pool[i].g.fixtureId);
      }
    };
    walk(0, [], 1, 0, new Set());
    const best = pickByWins(bestBy, winTarget(LEGS), (b) => b.prod >= SAFE_LO && b.prod <= SAFE_HI * 1.02) || pickByWins(bestBy, winTarget(LEGS), (b) => b.prod >= SAFE_LO * 0.95);
    if (best) return makeSlip(best.chosen, 'safe');
  }
  return null;
}

// High-chance combo: N different games, steady markets only, every leg at least minP % likely,
// total odds between lo and hi; picks the combination with the highest chance that ALL legs win.
// Legs priced from real bookmaker markets (margin removed) are preferred over model-only legs.
// bestBy[w] = best combination with exactly w straight wins; take the target number of wins or more if
// such a combination is in range, otherwise the one with the most wins that still fits
function pickByWins(bestBy, need, ok) {
  for (let w = bestBy.length - 1; w >= need; w--) if (bestBy[w] && ok(bestBy[w])) return bestBy[w];
  for (let w = need - 1; w >= 0; w--) if (bestBy[w] && ok(bestBy[w])) return bestBy[w];
  return null;
}
function buildCombo(picks, { legs, lo, hi, minP, minOdds = 1.1, maxOdds = 1.9, winMinP, strict = false, research = false, sideOnly = false, minValue = null }) {
  const wMin = winMinP ?? Math.max(minP - 5, 65);
  const now = Date.now();
  const games = picks.filter((p) => new Date(p.kickoff) - now > 20 * 60e3).slice(0, 30);
  const pool = [];
  for (const g of games) {
    // strict (premium): at least two independent views must agree, and the research checks must pass
    // minValue: our combined chance must beat the bookmaker's price by at least this much (value), where a price exists
    const okM = (m) => (minValue == null || (m.value != null && m.value >= minValue)) && (!sideOnly || HOME_SIDE.test(m.code) || AWAY_SIDE.test(m.code)) && (strict ? m.agree === true : (m.agree || !g.oursBacked)) && (!research || (m.rc = researchCheck(g, m)).ok);
    g.markets.filter((m) => (SAFE_MARKETS.has(m.code) || sideOnly) && m.probability >= minP && m.odds >= minOdds && m.odds <= maxOdds && okM(m))
      .sort((a, b) => (b.pMarket != null) - (a.pMarket != null) || (b.pOurs != null) - (a.pOurs != null) || b.probability - a.probability).slice(0, 3)
      .forEach((m) => pool.push({ g, m }));
    // the favourite to win, even when a safer market rates higher
    const w = g.markets.filter((m) => WIN.has(m.code) && m.probability >= wMin && m.odds >= minOdds && m.odds <= maxOdds && okM(m)).sort((a, b) => b.probability - a.probability)[0];
    if (w && !pool.some((x) => x.g === g && x.m.code === w.code)) pool.push({ g, m: w });
  }
  capPool(pool, 38);
  if (new Set(pool.map((x) => x.g.fixtureId)).size < legs) return null;
  // free picks: when enough games are confirmed by two or more independent views, use only those
  const agreed = pool.filter((x) => x.m.agree);
  if (new Set(agreed.map((x) => x.g.fixtureId)).size >= legs) pool.splice(0, pool.length, ...agreed);
  const bestBy = [];
  const walk = (start, chosen, prod, logp, used) => {
    if (prod > hi * 1.02) return;
    if (chosen.length === legs) {
      const inRange = prod >= lo && prod <= hi;
      const backed = chosen.filter((c) => c.m.pMarket != null).length + chosen.filter((c) => c.m.pOurs != null).length * 0.7;
      const tier = chosen.reduce((t, c) => t + Math.min(leagueRank(c.g.league), 20), 0);
      const wins = chosen.filter(isWin).length;
      
      const rsc = research ? chosen.reduce((s, c) => s + (c.m.rc?.score || 0) + (c.m.rc?.checked ? 0.01 : 0), 0) : 0;
      const score = (inRange ? 0 : 10 + Math.abs(prod - lo)) - logp - backed * 0.03 + tier * 0.002 - wins * 0.05 - rsc;
      if (!bestBy[wins] || score < bestBy[wins].score) bestBy[wins] = { score, chosen: chosen.slice(), prod };
      return;
    }
    for (let i = start; i < pool.length; i++) {
      if (used.has(pool[i].g.fixtureId)) continue;
      used.add(pool[i].g.fixtureId); chosen.push(pool[i]);
      walk(i + 1, chosen, prod * pool[i].m.odds, logp + Math.log(pool[i].m.probability / 100), used);
      chosen.pop(); used.delete(pool[i].g.fixtureId);
    }
  };
  walk(0, [], 1, 0, new Set());
  const best = pickByWins(bestBy, winTarget(legs), (b) => b.prod >= lo && b.prod <= hi * 1.02) || pickByWins(bestBy, winTarget(legs), (b) => b.prod >= lo * 0.9);
  return best ? best.chosen : null;
}
const BANKER_MIN = Number(process.env.BANKER_MIN_CHANCE || 84);
// Every slip has 4–5 games (5 when the day has enough strong games, else 4).
const FREE_SAFE = (legs) => ({ legs, lo: legs === 5 ? 2.4 : 2.0, hi: legs === 5 ? 3.6 : 3.0, minP: 76, winMinP: 68, minOdds: 1.1, maxOdds: 1.5 });
const FREE_MORE = (legs) => ({ legs, lo: legs === 5 ? 3.0 : 2.6, hi: legs === 5 ? 4.5 : 3.8, minP: 70, winMinP: 63, minOdds: 1.15, maxOdds: 1.65 });
const buildBanker = (picks) => { const c = buildCombo(picks, FREE_SAFE(5)) || buildCombo(picks, FREE_SAFE(4)); return c && makeSlip(c, 'banker'); };
// ---------- Premium tiers ----------
// Each Premium slip has strictly 3 or 4 team picks, EVERY pick at odds of 2.00 or more.
// Odds of 2.00 mean the bookmakers rate a pick at about 50% or less, so "high chance" here means the
// highest chance available at those odds: picks where our combined estimate (bookmakers, our ratings,
// the data provider) is at least as high as the price implies (value), agreed by two or more views and
// passing the research checks (form, head-to-head, injuries). If not enough games qualify, there is
// no slip for that tier that day rather than a weaker one.
const TIERS = {
  gold:   { legsTry: [3, 4], lo: 8, hi: 40, minP: 48, winMinP: 48, minOdds: 2.0, maxOdds: 2.6, minValue: -0.015 },
  silver: { legsTry: [3, 4], lo: 8, hi: 60, minP: 45, winMinP: 45, minOdds: 2.0, maxOdds: 3.0, minValue: -0.02 },
  bronze: { legsTry: [4, 3], lo: 8, hi: 120, minP: 40, winMinP: 40, minOdds: 2.0, maxOdds: 3.6, minValue: -0.03 },
};
const TIER_KINDS = Object.keys(TIERS);
function buildTier(kind, picks) {
  const t = TIERS[kind];
  for (const legs of t.legsTry) {
    const c = buildCombo(picks, { ...t, legs, strict: true, research: true, sideOnly: true });
    if (c && c.length === legs && c.every((x) => x.m.odds >= 2.0)) return makeSlip(c, kind);
  }
  return null;
}
const buildDouble = (picks) => { const c = buildCombo(picks, FREE_MORE(5)) || buildCombo(picks, FREE_MORE(4)); return c && makeSlip(c, 'double'); };

function makeSlip(chosen, kind) {
  const legs = chosen.sort((a, b) => a.g.kickoff.localeCompare(b.g.kickoff)).map(({ g, m }) => ({
    fixtureId: g.fixtureId, league: g.league, kickoff: g.kickoff, home: g.home, away: g.away, probs: g.probs, xg: g.xg,
    code: m.code, market: m.group, tip: m.label, probability: m.probability, source: m.source, pOurs: m.pOurs, pMarket: m.pMarket, pApi: m.pApi, agree: m.agree, odds: m.odds, fairOdds: m.fairOdds, bookOdds: m.bookOdds, bestBook: m.bestBook, books: m.books,
    markets: g.markets, alts: alternativesFor(g.markets, m), why: [...researchCheck(g, m).lines, ...whyText(g, m)], status: 'pending', score: null, minute: null,
  }));
  return {
    id: kind + '-' + legs[0].kickoff.slice(0, 10) + '-' + legs.map((l) => l.fixtureId).join('').slice(-6), kind,
    createdAt: new Date().toISOString(), legs,
    totalOdds: +legs.reduce((s, l) => s * l.odds, 1).toFixed(2),
    chance: +(legs.reduce((s, l) => s * (l.probability / 100), 1) * 100).toFixed(1),
    status: 'pending',
  };
}

function slipStatus(slip) {
  const st = slip.legs.map((l) => l.status);
  if (st.includes('lost')) return 'lost';
  if (st.every((s) => s === 'won' || s === 'void')) return st.every((s) => s === 'void') ? 'void' : 'won';
  if (st.some((s) => s === 'live' || s === 'won')) return 'live';
  return 'pending';
}

// Apply a fixture's current state to a slip leg; returns true if anything changed
function applyToLeg(leg, f) {
  const s = f.fixture.status.short;
  const before = JSON.stringify([leg.status, leg.score, leg.minute]);
  // bets are settled on the 90-minute result (international bookmaker rule): ignore extra time and penalties
  const ft = f.score?.fulltime;
  const reg = ft && ft.home != null && ['AET', 'PEN', 'ET', 'BT', 'P'].includes(s);
  const hg = reg ? ft.home : f.goals.home, ag = reg ? ft.away : f.goals.away;
  if ((DONE.includes(s) || (reg && ['ET', 'BT', 'P'].includes(s))) && hg != null) { leg.status = settle(leg.code, leg.home, leg.away, hg, ag); leg.score = [hg, ag]; leg.minute = null; }
  else if (LIVE.includes(s)) { leg.status = 'live'; leg.score = [hg ?? 0, ag ?? 0]; leg.minute = s === 'HT' ? 'HT' : (f.fixture.status.elapsed ? f.fixture.status.elapsed + "'" : 'Live'); }
  else if (VOID.includes(s)) { leg.status = 'void'; leg.minute = null; }
  return JSON.stringify([leg.status, leg.score, leg.minute]) !== before;
}

const cachedDay = {}; // one fixtures call per date per run, shared by both slips
async function updateSlipScores(slip) {
  const open = slip.legs.filter((l) => !['won', 'lost', 'void'].includes(l.status) && new Date(l.kickoff) <= Date.now());
  if (!open.length || !KEY || slip.source === 'demo') return false;
  let changed = false;
  const dates = [...new Set(open.map((l) => l.kickoff.slice(0, 10)))];
  for (const d of dates) {
    const list = cachedDay[d] || (cachedDay[d] = await api('/fixtures', { date: d, timezone: 'UTC' }));
    for (const f of list) {
      const leg = slip.legs.find((l) => l.fixtureId === f.fixture.id);
      if (leg && applyToLeg(leg, f)) changed = true;
    }
  }
  return changed;
}

// ---------- exchange rates (KES, USD, EUR), refreshed daily ----------
// Rates by ExchangeRate-API (open access, no key). Fallback: mid-market rates checked 12 Dec 2026.
async function updateFx(state) {
  const fallback = { base: 'USD', rates: { USD: 1, KES: 129.5, EUR: 0.906 }, date: '2026-12-12', source: 'saved' };
  if (state.fx && Date.now() - state.fx.at < 20 * 3600e3) return false;
  try {
    const r = await fetch('https://open.er-api.com/v6/latest/USD');
    const j = await r.json();
    if (j.result !== 'success' || !j.rates.KES || !j.rates.EUR) throw new Error('bad response');
    state.fx = { at: Date.now(), base: 'USD', rates: { USD: 1, KES: j.rates.KES, EUR: j.rates.EUR }, date: j.time_last_update_utc, source: 'ExchangeRate-API' };
  } catch (e) {
    console.warn('fx update failed:', e.message);
    if (!state.fx) state.fx = { at: 0, ...fallback };
    else return false;
  }
  write(path.join(OUT, 'fx.json'), state.fx);
  return true;
}

// ---------- main ----------
const isOpen = (s) => s.legs.some((l) => !['won', 'lost', 'void'].includes(l.status));

(async () => {
  const state = read(STATE, { cache: {}, history: [], slips: [], lastFull: 0 });
  if (state.budget) budget = state.budget;
  const prevPicks = read(path.join(OUT, 'picks.json'), null);
  let publish = false;

  // 1) Live scores for the current free slip (cheap: one call)
  for (const s of state.slips) if (!s.kind) s.kind = 'value';
  let justFinished = false;
  for (const open of state.slips.filter(isOpen)) {
    try { if (await updateSlipScores(open)) { open.status = slipStatus(open); publish = true; if (!isOpen(open)) justFinished = true; } }
    catch (e) { console.warn('score update failed:', e.message); }
  }

  // 2) Full refresh when due
  const full = FORCE || justFinished || !prevPicks || Date.now() - (state.lastFull || 0) > FULL_EVERY_H * 3600e3;
  let picks = null, data = null;
  if (full && (!state.model || Date.now() - state.model.at > 12 * 3600e3)) {
    try {
      const fetchText = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(r.status); return r.text(); };
      const built = await MODEL.buildModels(fetchText);
      if (Object.keys(built.models).length) {
        for (const m of Object.values(built.models)) delete m.matches;
        state.model = { at: Date.now(), models: built.models, leagues: built.leagues };
      }
      console.log('model leagues:', built.leagues.join(' '));
    } catch (e) { console.warn('model build failed:', e.message); }
  }
  MODELS = state.model?.models || {};
  if (full) {
    if (KEY) {
      try { data = await liveData(state); }
      catch (e) { console.error('API-Football refresh failed:', e.message); }
    }
    // backup feed (no key needed) when API-Football is missing, suspended or returns nothing
    if (!data || !data.upcoming.length) {
      try {
        const fetchText = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(r.status); return r.text(); };
        const b = await BACKUP.backupData(fetchText);
        console.log('backup feed games:', b.upcoming.length);
        if (b.upcoming.length) data = b;
      } catch (e) { console.warn('backup feed failed:', e.message); }
    }
    if (!data && !KEY) data = demoData();
    if (!data) console.error('Full refresh failed, keeping current data');
  }
  if (data) {
    state.lastFull = Date.now();
    if (data.source === 'live') state.slips = state.slips.filter((s) => s.source === 'live' || !isOpen(s)).filter((s) => s.source === 'live');
    picks = data.upcoming.map(toPick).filter(Boolean).sort((a, b) => a.kickoff.localeCompare(b.kickoff));
    // injuries and suspensions for the strongest candidates (premium research)
    if (data.source === 'live' && KEY) { try { const n = await fetchInjuries(state, picks); if (n) console.log('injury checks:', n); } catch (e) { console.warn('injuries:', e.message); } }
    else for (const g of picks) g.injuries = (state.inj || {})[g.fixtureId] || null;
    // research lines lead each pick's reasons
    for (const p of picks) { const m = p.markets.find((x) => x.code === p.code); if (m) p.why = [...researchCheck(p, m).lines, ...p.why]; }

    // settle the per-pick track record (frozen at kick-off)
    if (data.source === 'live') {
      for (const p of picks) {
        if (new Date(p.kickoff) - Date.now() <= (FULL_EVERY_H + 1) * 3600e3 && !state.history.find((h) => h.fixtureId === p.fixtureId)) {
          state.history.push({ fixtureId: p.fixtureId, league: p.league, kickoff: p.kickoff, home: p.home, away: p.away, code: p.code, market: p.market, tip: p.tip, probability: p.probability, odds: p.odds, result: null });
        }
      }
      for (const r of data.recent) {
        const h = state.history.find((x) => x.fixtureId === r.id && !x.result);
        if (h && r.hg != null) Object.assign(h, { result: settle(h.code, h.home, h.away, r.hg, r.ag), home_goals: r.hg, away_goals: r.ag });
        // also settle slip legs from full results, in case a quick check was missed
        for (const s of state.slips) for (const l of s.legs) if (l.fixtureId === r.id && !['won', 'lost'].includes(l.status) && r.hg != null) {
          l.status = settle(l.code, l.home, l.away, r.hg, r.ag); l.score = [r.hg, r.ag]; l.minute = null; s.status = slipStatus(s);
        }
      }
    }
    publish = true;
    // slim copy of every priced fixture, for jackpot predictions between full refreshes
    state.jpPool = picks.map((g) => {
      const mk = (c) => g.markets.find((m) => m.code === c);
      const [m1, mx, m2] = ['1', 'X', '2'].map(mk);
      if (!m1 || !mx || !m2) return null;
      return {
        fixtureId: g.fixtureId, league: g.league, kickoff: g.kickoff, home: g.home, away: g.away, xg: g.xg,
        p1: m1.probability, px: mx.probability, p2: m2.probability, source: g.marketBacked ? 'market' : g.oursBacked ? 'ours' : 'provider',
        whyBy: Object.fromEntries([m1, mx, m2].map((m) => [m.code, whyText({ home: g.home, away: g.away, ours: g.ours }, m)])),
      };
    }).filter(Boolean);
  }
  // results for jackpot games
  state.jpResults = state.jpResults || {};
  if (data) for (const r of data.recent || []) if (r.hg != null) state.jpResults[r.id] = [r.hg, r.ag];

  // 3) New free slip once the last one is finished (or none yet)
  // ONE free slip and ONE premium slip per day (Nairobi calendar day), built from that day's games.
  // Today's and tomorrow's are made as soon as fixtures are known, so a new day never starts without one.
  for (const x of state.slips) if (!x.date) x.date = dayOf(x.legs[0].kickoff);
  const today = dayOf(new Date().toISOString());
  const tomorrow = dayOf(new Date(Date.now() + 864e5).toISOString());
  if (picks) {
    for (const day of [today, tomorrow]) {
      const usedBy = { free: new Set(), prem: new Set() };
      const tierOf = (k) => (['banker', 'double'].includes(k) ? 'free' : 'prem');
      for (const x of state.slips.filter((x) => x.date === day)) x.legs.forEach((l) => usedBy[tierOf(x.kind)].add(l.fixtureId));
      // the earlier premium slips (odds 3-4 and big odds) give way to the tiers if none of their games has started
      state.slips = state.slips.filter((x) => !(x.date === day && ['safe', 'value'].includes(x.kind) && x.legs.every((l) => new Date(l.kickoff) > Date.now() + 10 * 60e3)));
      for (const [kind, build] of [['banker', buildBanker], ['double', buildDouble], ...TIER_KINDS.map((k) => [k, (g) => buildTier(k, g)])]) {
        if (state.slips.find((x) => x.kind === kind && x.date === day)) continue;
        const used = usedBy[tierOf(kind)];
        const dayGames = picks.filter((p) => dayOf(p.kickoff) === day);
        // premium tiers use different games from each other when possible, otherwise may share
        const fresh = build(dayGames.filter((p) => !used.has(p.fixtureId))) || (TIER_KINDS.includes(kind) ? build(dayGames) : null);
        if (fresh) {
          Object.assign(fresh, { date: day, source: data ? data.source : 'demo', id: kind + '-' + day });
          state.slips.unshift(fresh); publish = true;
          fresh.legs.forEach((l) => used.add(l.fixtureId));
        }
      }
    }
  }
  state.slips.sort((a, b) => b.date.localeCompare(a.date));
  const ofDay = (kind, day) => state.slips.find((x) => x.kind === kind && x.date === day) || null;
  // the premium slip's tips stay hidden until kick-off of each game
  const lockLeg = (l) => (new Date(l.kickoff) <= Date.now() || ['won', 'lost', 'void'].includes(l.status) ? l : { fixtureId: l.fixtureId, league: l.league, kickoff: l.kickoff, home: l.home, away: l.away, status: l.status, locked: true });
  const lockSlip = (x) => x && { ...x, legs: x.legs.map(lockLeg) };
  const FREE = ['banker', 'double'], PREMIUM = ['gold', 'silver', 'bronze', 'safe', 'value'];
  // the tier that can open a slip (the earlier premium slips count as Bronze)
  const slipTier = (x) => (TIER_KINDS.includes(x.kind) ? x.kind : 'bronze');
  const RANK = { bronze: 1, silver: 2, gold: 3 };
  // older days (before 17 Dec 2026) had the 3-4 odds slip as the free slip
  const isFreeSlip = (x) => FREE.includes(x.kind) || (x.kind === 'safe' && x.date < '2026-12-17');
  const slip = ofDay('banker', today) || ofDay('banker', tomorrow);
  const vslip = ofDay('value', today) || ofDay('value', tomorrow);
  const premiumSlip = lockSlip(vslip);
  const freeSlips = [today, tomorrow].flatMap((d) => FREE.map((k) => ofDay(k, d))).filter(Boolean);
  const premiumSlips = [today, tomorrow].flatMap((d) => PREMIUM.map((k) => ofDay(k, d))).filter(Boolean);
  state.slips = state.slips.slice(0, 240); // about 4 months of daily slips

  if (await updateFx(state)) publish = true;
  if (!fs.existsSync(path.join(OUT, 'fx.json')) && state.fx) { write(path.join(OUT, 'fx.json'), state.fx); publish = true; }

  // live scores snapshot (the Cloudflare site also fetches fresher scores itself)
  if (data) {
    const rows = data.all || data.upcoming.map((f) => ({ id: f.id, league: f.league, kickoff: f.kickoff, home: f.home, away: f.away, status: 'NS', elapsed: null, hg: null, ag: null }));
    write(path.join(OUT, 'scores.json'), { updatedAt: new Date().toISOString(), source: data.source, fixtures: rows.sort((a, b) => a.kickoff.localeCompare(b.kickoff)) });
  }

  // Jackpot predictions from jackpot.txt (rebuilt when the list, the prices or results change)
  {
    const text = JACKPOT.readList(path.join(__dirname, '..', 'jackpot.txt'));
    const pool = (state.jpPool || []).map((p) => ({ ...p, why: null }));
    const jps = JACKPOT.buildJackpots(text, pool, MODELS);
    // drop links to games no longer in the list
    const keys = new Set(jps.flatMap((j) => j.games.map((g) => JACKPOT.gameKey(g))));
    for (const k of Object.keys(state.jpFix || {})) if (!keys.has(k)) delete state.jpFix[k];
    for (const j of jps) for (const g of j.games) {
      const fx = (state.jpFix || {})[JACKPOT.gameKey(g)];
      if (fx) {
        g.fixtureId = g.fixtureId || fx.id; g.league = g.league || fx.league; g.kickoff = fx.kickoff;
        // jackpots are settled on the 90-minute result (cup games may go to extra time)
        if (DONE.includes(fx.status) && fx.hg != null) state.jpResults[fx.id] = fx.ft || [fx.hg, fx.ag];
      }
      const row = pool.find((p) => p.fixtureId && p.fixtureId === g.fixtureId);
      if (row && g.pick) g.why = (state.jpPool.find((p) => p.fixtureId === row.fixtureId).whyBy || {})[g.pick] || g.why;
      const res = g.fixtureId && state.jpResults[g.fixtureId];
      if (res) {
        const [hg, ag] = res, o = hg > ag ? '1' : hg === ag ? 'X' : '2';
        Object.assign(g, { score: res, result: o, status: o === g.pick ? 'won' : 'lost' });
      }
    }
    const sig = JSON.stringify(jps.map((j) => [j.id, j.games.map((g) => [g.pick, g.pickB, g.p1, g.px, g.status, g.kickoff, g.fixtureId, g.note])]));
    if (sig !== state.jpSig || !fs.existsSync(path.join(OUT, 'jackpot.json'))) {
      state.jpSig = sig; publish = true;
      write(path.join(OUT, 'jackpot.json'), { updatedAt: new Date().toISOString(), jackpots: jps });
    }
  }

  // the member files must always exist (a missing file would break the site for members)
  if (['premium-bronze', 'premium-silver', 'premium-gold', 'premium', 'picks', 'results'].some((f) => !fs.existsSync(path.join(OUT, f + '.json')))) publish = true;

  // 4) Publish
  if (publish) {
    const source = data ? data.source : prevPicks?.source || 'demo';
    const freeIds = new Set([...freeSlips, ...premiumSlips].flatMap((x) => x.legs.map((l) => l.fixtureId)));
    const listed = data ? picks : (prevPicks?.picks || []);
    const visible = listed.filter((p) => new Date(p.kickoff).getTime() > Date.now() - 2 * 3600e3 && !freeIds.has(p.fixtureId));
    const common = { updatedAt: new Date(state.lastFull || Date.now()).toISOString(), source, error: null, pickOfTheDay: null, slip, freeSlips };
    write(path.join(OUT, 'picks.json'), {
      ...common, premiumSlip, premiumSlips: premiumSlips.map(lockSlip),
      picks: visible.map((p) => ({ fixtureId: p.fixtureId, league: p.league, kickoff: p.kickoff, home: p.home, away: p.away, locked: true })),
    });
    // Premium edition: served only to paying members (Cloudflare middleware); never uploaded to GitHub Pages
    // one file per tier: a tier opens its own slips and those of lower tiers; all paid tiers see every single pick
    for (const tier of ['bronze', 'silver', 'gold']) {
      const slipsFor = premiumSlips.map((x) => (RANK[slipTier(x)] <= RANK[tier] ? x : lockSlip(x)));
      write(path.join(OUT, `premium-${tier}.json`), { ...common, tier, premiumSlip: vslip, premiumSlips: slipsFor, picks: visible });
    }
    write(path.join(OUT, 'premium.json'), { ...common, tier: 'gold', premiumSlip: vslip, premiumSlips, picks: visible });
    const settled = state.history.filter((h) => h.result === 'won' || h.result === 'lost').sort((a, b) => b.kickoff.localeCompare(a.kickoff));
    const won = settled.filter((h) => h.result === 'won');
    const done = state.slips.filter((s) => ['won', 'lost'].includes(s.status));
    write(path.join(OUT, 'results.json'), {
      record: {
        picks: settled.length, won: won.length, hitRate: settled.length ? Math.round((won.length / settled.length) * 100) : null,
        profitUnits: +(won.reduce((s, h) => s + (h.odds - 1), 0) - (settled.length - won.length)).toFixed(2),
        today,
        slips: done.filter(isFreeSlip).length, slipsWon: done.filter((s) => isFreeSlip(s) && s.status === 'won').length,
        bankers: done.filter((s) => s.kind === 'banker').length, bankersWon: done.filter((s) => s.kind === 'banker' && s.status === 'won').length,
        doubles: done.filter((s) => s.kind === 'double').length, doublesWon: done.filter((s) => s.kind === 'double' && s.status === 'won').length,
        premiumSlips: done.filter((s) => !isFreeSlip(s)).length, premiumSlipsWon: done.filter((s) => !isFreeSlip(s) && s.status === 'won').length,
        tiers: Object.fromEntries(TIER_KINDS.map((k) => [k, { slips: done.filter((s) => s.kind === k).length, won: done.filter((s) => s.kind === k && s.status === 'won').length }])),
      },
      slips: [],
      days: Object.fromEntries([...new Set(state.slips.map((x) => x.date))].map((d) => [d, Object.fromEntries(['banker', 'double', ...TIER_KINDS, 'safe', 'value'].map((k) => {
        const x = ofDay(k, d); if (!x) return [k, null];
        const out = isFreeSlip(x) ? x : lockSlip(x);
        return [k, { ...out, free: isFreeSlip(x), legs: out.legs.map(({ markets, books, alts, ...l }) => l) }];
      }))])),
      settled: settled.slice(0, 50),
      recent: data ? data.recent.slice(0, 40) : read(path.join(OUT, 'results.json'), { recent: [] }).recent,
    });
  }
  state.budget = budget;
  write(STATE, state);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `publish=${publish}\n`);
  console.log(`budget=${budget.used}/${DAILY_BUDGET} publish=${publish} full=${!!data} banker=${slip ? slip.legs[0].tip + ' ' + slip.chance + '%' : 'none'} double=${freeSlips.find((x) => x.kind === 'double')?.chance ?? 'none'}% tiers=${TIER_KINDS.map((k) => { const x = ofDay(k, today) || ofDay(k, tomorrow); return k + ':' + (x ? x.legs.length + '@' + x.totalOdds + '/' + x.chance + '%' : 'none'); }).join(',')} api_calls=${calls}`);
})();
