// Jackpot predictions (e.g. SportPesa Mega Jackpot, 17 games; Midweek Jackpot, 13 games).
//
// The games come from jackpot.txt in the repository (edit it on GitHub each week):
//
//   name: SportPesa Mega Jackpot
//   2026-12-19 17:00 | AC Milan vs Como
//   2026-12-20 13:00 | Albacete vs Mallorca
//
// Times are Kenya time. Several jackpots can follow each other, each starting with "name:".
// Each game gets a 1 / X / 2 pick from three views where available (bookmakers with the margin
// removed, our Dixon–Coles ratings, the data provider), and the least certain games get a
// suggested double (two outcomes), as jackpot tickets allow.
const fs = require('fs');
const MODEL = require('./model');

const DOUBLES = Number(process.env.JACKPOT_DOUBLES || 3);

function parseList(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const nm = line.match(/^name\s*:\s*(.+)$/i);
    if (nm) { cur = { name: nm[1].trim(), games: [] }; out.push(cur); continue; }
    const m = line.match(/^(?:(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?\s*\|\s*)?(.+?)\s+(?:vs?\.?|-|–)\s+(.+)$/i);
    if (!m) continue;
    if (!cur) { cur = { name: 'Jackpot', games: [] }; out.push(cur); }
    const kickoff = m[1] ? new Date(`${m[1]}T${(m[2] || '12:00').padStart(5, '0')}:00+03:00`).toISOString() : null;
    cur.games.push({ n: cur.games.length + 1, home: m[3].trim(), away: m[4].trim(), kickoff });
  }
  return out.filter((j) => j.games.length);
}

const outcome1x2 = (g) => {
  let p1 = 0, px = 0, p2 = 0;
  for (let i = 0; i < g.length; i++) for (let j = 0; j < g[i].length; j++) { if (i > j) p1 += g[i][j]; else if (i === j) px += g[i][j]; else p2 += g[i][j]; }
  return { p1, px, p2 };
};

// find the game among the fixtures we priced (bookmakers + our model + provider)
function findPriced(pool, game) {
  for (const p of pool) {
    if (game.kickoff && Math.abs(new Date(p.kickoff) - new Date(game.kickoff)) > 36 * 3600e3) continue;
    if (MODEL.matchTeam(game.home, [p.home]) && MODEL.matchTeam(game.away, [p.away])) return p;
  }
  return null;
}

function predictGame(game, pool, models) {
  const priced = findPriced(pool, game);
  let p1, px, p2, source, why = [], xg = null;
  if (priced && priced.p1 != null) {
    ({ p1, px, p2 } = priced); source = priced.source || 'blend'; why = priced.why || []; xg = priced.xg || null;
  } else {
    const m = MODEL.predict(models, null, game.home, game.away);
    if (m) {
      ({ p1, px, p2 } = outcome1x2(MODEL.dcGrid(m.lh, m.la)));
      p1 *= 100; px *= 100; p2 *= 100; source = 'ours'; xg = { home: m.lh, away: m.la };
      why = [`Our ratings: ${game.home} ${m.lh.toFixed(1)} – ${m.la.toFixed(1)} ${game.away} expected goals`];
      if (m.home?.form && m.away?.form) why.push(`Form (last 5): ${game.home} ${m.home.form} · ${game.away} ${m.away.form}`);
      if (m.cross) why.push('Teams from different leagues: league strength taken into account');
    }
  }
  const base = { n: game.n, home: game.home, away: game.away, kickoff: priced?.kickoff || game.kickoff, league: priced?.league || null, fixtureId: priced?.fixtureId || null };
  // no rating for this game: typical home/draw/away rates, and always covered with a double
  if (p1 == null) return { ...base, p1: 45, px: 27, p2: 28, pick: '1', pickP: 45, double: '1X', doubleP: 72, confidence: 0, noData: true, source: 'none', why: ['We have no reliable data for this game, so the pick follows typical home-win rates (about 45%). It is covered with a double (1X).'] };
  const s = p1 + px + p2;
  const pr = { '1': (p1 / s) * 100, X: (px / s) * 100, '2': (p2 / s) * 100 };
  const order = Object.entries(pr).sort((a, b) => b[1] - a[1]);
  const pick = order[0][0];
  const two = [order[0][0], order[1][0]].sort((a, b) => '1X2'.indexOf(a) - '1X2'.indexOf(b)).join('');
  return { ...base, p1: +pr['1'].toFixed(1), px: +pr.X.toFixed(1), p2: +pr['2'].toFixed(1), pick, pickP: +order[0][1].toFixed(1), double: two, doubleP: +(order[0][1] + order[1][1]).toFixed(1), confidence: +order[0][1].toFixed(1), source, xg, why };
}

// pool rows: { fixtureId, league, kickoff, home, away, p1, px, p2, source, why, xg }
function buildJackpots(text, pool, models) {
  return parseList(text).map((j) => {
    const games = j.games.map((g) => predictGame(g, pool, models));
    // the least certain games get a double (games without data are already covered)
    const ranked = games.filter((g) => !g.noData).sort((a, b) => a.confidence - b.confidence);
    const dbl = new Set(ranked.slice(0, DOUBLES).map((g) => g.n));
    for (const g of games) g.useDouble = !!g.noData || dbl.has(g.n);
    const lines = games.reduce((k, g) => k * (g.useDouble ? 2 : 1), 1);
    const chanceSingle = games.reduce((c, g) => c * (g.pickP / 100), 1);
    const chanceDoubles = games.reduce((c, g) => c * ((g.useDouble ? g.doubleP : g.pickP) / 100), 1);
    const avg = ranked.length ? ranked.reduce((s, g) => s + g.confidence, 0) / ranked.length : 0;
    return {
      id: (j.name + '-' + (games.find((g) => g.kickoff)?.kickoff || '').slice(0, 10)).toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
      name: j.name, games, lines,
      expectedCorrect: +(games.reduce((s, g) => s + g.pickP / 100, 0)).toFixed(1),
      chanceSingle: +(chanceSingle * 100).toPrecision(2), chanceDoubles: +(chanceDoubles * 100).toPrecision(2), avgConfidence: Math.round(avg),
      firstKickoff: games.map((g) => g.kickoff).filter(Boolean).sort()[0] || null,
    };
  });
}

function readList(file) { try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; } }

module.exports = { buildJackpots, parseList, readList };
