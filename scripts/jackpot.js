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
    const parts = line.split('|').map((x) => x.trim());
    let dt = null, teams = parts[0], rest = parts.slice(1);
    if (/^\d{4}-\d{2}-\d{2}/.test(parts[0])) { dt = parts[0]; teams = parts[1] || ''; rest = parts.slice(2); }
    const m = teams.match(/^(.+?)\s+(?:vs?\.?|-|–)\s+(.+)$/i);
    if (!m) continue;
    if (!cur) { cur = { name: 'Jackpot', games: [] }; out.push(cur); }
    const dm = dt && dt.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?/);
    const kickoff = dm ? new Date(`${dm[1]}T${(dm[2] || '12:00').padStart(5, '0')}:00+03:00`).toISOString() : null;
    const pm = (rest[0] || '').match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/);
    const research = pm ? { p1: +pm[1], px: +pm[2], p2: +pm[3] } : null;
    const note = (pm ? rest[1] : rest[0]) || null;
    cur.games.push({ n: cur.games.length + 1, home: m[1].trim(), away: m[2].trim(), kickoff, research, note });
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
  // our researched probabilities (odds, form, team news, several models) count for 60%
  if (game.research) {
    const r = game.research, rs = r.p1 + r.px + r.p2;
    if (p1 == null) { p1 = r.p1; px = r.px; p2 = r.p2; source = 'research'; }
    else {
      const t = p1 + px + p2;
      p1 = 0.6 * (r.p1 / rs) * 100 + 0.4 * (p1 / t) * 100; px = 0.6 * (r.px / rs) * 100 + 0.4 * (px / t) * 100; p2 = 0.6 * (r.p2 / rs) * 100 + 0.4 * (p2 / t) * 100;
      source = 'research+' + source;
    }
  }
  if (game.note) why = [game.note, ...why];
  const base = { n: game.n, home: game.home, away: game.away, kickoff: priced?.kickoff || game.kickoff, league: priced?.league || null, fixtureId: priced?.fixtureId || null };
  // no rating for this game: typical home/draw/away rates, and always covered with a double
  if (p1 == null) return { ...base, p1: 45, px: 27, p2: 28, pick: '1', pickP: 45, double: '1X', doubleP: 72, confidence: 0, noData: true, source: 'none', why: ['We have no reliable data for this game, so the pick follows typical home-win rates (about 45%). It is covered with a double (1X).'] };
  const s = p1 + px + p2;
  const pr = { '1': (p1 / s) * 100, X: (px / s) * 100, '2': (p2 / s) * 100 };
  const g = { ...base, p1: +pr['1'].toFixed(1), px: +pr.X.toFixed(1), p2: +pr['2'].toFixed(1), source, xg, why };
  return setPick(g, Object.entries(pr).sort((a, b) => b[1] - a[1])[0][0]);
}

const ORD = (s) => [...s].sort((a, b) => '1X2'.indexOf(a) - '1X2'.indexOf(b)).join('');
function setPick(g, pick) {
  const pr = { '1': g.p1, X: g.px, '2': g.p2 };
  // the double covers the pick plus the next most likely result (an X pick pairs with the stronger side)
  const other = Object.entries(pr).filter(([k]) => k !== pick).sort((a, b) => b[1] - a[1])[0][0];
  return Object.assign(g, { pick, pickP: +pr[pick].toFixed(1), double: ORD(pick + other), doubleP: +(pr[pick] + pr[other]).toFixed(1), confidence: +pr[pick].toFixed(1) });
}
// Pure "most likely result" picks almost never include draws, yet about a quarter of matches end level.
// So balanced games with a strong draw chance are picked as X, aiming for roughly 20–30% draws.
const DRAW_SHARE = Number(process.env.JACKPOT_DRAW_SHARE || 0.28);
function mixDraws(games) {
  const rated = games.filter((g) => !g.noData);
  const cands = rated.map((g) => ({ g, gap: Math.max(g.p1, g.p2) - g.px, bal: Math.abs(g.p1 - g.p2) }))
    .filter((c) => c.g.px >= 27 && c.gap <= 10 && c.bal <= 12)
    .sort((a, b) => a.gap - b.gap || a.bal - b.bal);
  const want = Math.max(1, Math.round(rated.length * DRAW_SHARE));
  const have = rated.filter((g) => g.pick === 'X').length;
  for (const c of cands.slice(0, Math.max(0, want - have))) { setPick(c.g, 'X'); c.g.why = [`Balanced game (${Math.round(c.g.p1)}–${Math.round(c.g.px)}–${Math.round(c.g.p2)}): picked as a draw to keep a realistic mix`, ...(c.g.why || [])]; }
}

// Set B: a second ticket for players who place two. It keeps Set A's strongest picks and switches the
// closest calls (about a third of the games) to their next most likely result, so one of the two tickets
// is right on each of those games whenever it ends in either of its two likeliest results.
const SET_B_SHARE = Number(process.env.JACKPOT_SET_B_SHARE || 0.35);
function buildSetB(games) {
  const pr = (g) => ({ '1': g.p1, X: g.px, '2': g.p2 });
  for (const g of games) {
    const p = pr(g);
    g.altPick = Object.entries(p).filter(([k]) => k !== g.pick).sort((a, b) => b[1] - a[1])[0][0];
    g.altP = +p[g.altPick].toFixed(1);
    g.pickB = g.pick; g.pickBP = g.pickP;
  }
  const n = Math.max(1, Math.round(games.length * SET_B_SHARE));
  const gap = (g) => g.pickP - g.altP;
  // keep Set B mixed too: about half the switches turn close home/away picks into draws,
  // the other half turn Set A's draws into the stronger side
  const toDraw = games.filter((g) => g.pick !== 'X' && g.altPick === 'X').sort((a, b) => gap(a) - gap(b));
  const fromDraw = games.filter((g) => g.pick === 'X').sort((a, b) => gap(a) - gap(b));
  const chosen = [...toDraw.slice(0, Math.ceil(n / 2)), ...fromDraw.slice(0, Math.floor(n / 2))];
  for (const g of games.slice().sort((a, b) => gap(a) - gap(b))) if (chosen.length < n && !chosen.includes(g)) chosen.push(g);
  for (const g of chosen) { g.pickB = g.altPick; g.pickBP = g.altP; g.switchedB = true; }
}

// pool rows: { fixtureId, league, kickoff, home, away, p1, px, p2, source, why, xg }
function buildJackpots(text, pool, models) {
  return parseList(text).map((j) => {
    const games = j.games.map((g) => predictGame(g, pool, models));
    mixDraws(games);
    buildSetB(games);
    // the least certain games get a double (games without data are already covered)
    const ranked = games.filter((g) => !g.noData).sort((a, b) => a.confidence - b.confidence);
    const dbl = new Set(ranked.slice(0, DOUBLES).map((g) => g.n));
    for (const g of games) g.useDouble = !!g.noData || dbl.has(g.n);
    const lines = games.reduce((k, g) => k * (g.useDouble ? 2 : 1), 1);
    const chanceSingle = games.reduce((c, g) => c * (g.pickP / 100), 1);
    const chanceDoubles = games.reduce((c, g) => c * ((g.useDouble ? g.doubleP : g.pickP) / 100), 1);
    const avg = ranked.length ? ranked.reduce((s, g) => s + g.confidence, 0) / ranked.length : 0;
    const expB = games.reduce((s, g) => s + g.pickBP / 100, 0);
    return {
      expectedCorrectB: +expB.toFixed(1), switchedB: games.filter((g) => g.switchedB).length,
      id: (j.name + '-' + (games.find((g) => g.kickoff)?.kickoff || '').slice(0, 10)).toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
      name: j.name, games, lines,
      expectedCorrect: +(games.reduce((s, g) => s + g.pickP / 100, 0)).toFixed(1),
      chanceSingle: +(chanceSingle * 100).toPrecision(2), chanceDoubles: +(chanceDoubles * 100).toPrecision(2), avgConfidence: Math.round(avg),
      firstKickoff: games.map((g) => g.kickoff).filter(Boolean).sort()[0] || null,
    };
  });
}

const norm = (t) => String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const gameKey = (g) => norm(g.home) + '|' + norm(g.away);
function readList(file) { try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; } }

module.exports = { buildJackpots, parseList, readList, gameKey };
