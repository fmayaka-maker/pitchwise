// Betting markets from a score model.
// We fit a Poisson goals model (expected goals for each side) to the match's win/draw/win
// probabilities, then price every score-based market from it. Each market can be settled
// from the final score alone, so results are ticked automatically.

const MAXG = 10;
const fact = [1]; for (let i = 1; i <= MAXG; i++) fact[i] = fact[i - 1] * i;
const pois = (k, l) => Math.exp(-l) * l ** k / fact[k];

function scoreGrid(lh, la) {
  const g = [];
  for (let h = 0; h <= MAXG; h++) { g[h] = []; for (let a = 0; a <= MAXG; a++) g[h][a] = pois(h, lh) * pois(a, la); }
  return g;
}
const sum = (g, fn) => { let s = 0; for (let h = 0; h <= MAXG; h++) for (let a = 0; a <= MAXG; a++) if (fn(h, a)) s += g[h][a]; return s; };

// Find expected goals (home, away) whose 1X2 best matches the given percentages
function fitGoals(probs) {
  const t = { h: probs.home / 100, d: probs.draw / 100, a: probs.away / 100 };
  let best = null;
  for (let lh = 0.2; lh <= 3.6; lh += 0.05) {
    for (let la = 0.15; la <= 3.2; la += 0.05) {
      const g = scoreGrid(lh, la);
      const h = sum(g, (x, y) => x > y), d = sum(g, (x, y) => x === y), a = 1 - h - d;
      // a gentle pull towards a typical top-league total (about 2.7 goals) keeps goal markets realistic
      // when the win/draw/win split alone can't pin the total down (e.g. heavy favourites)
      const err = (h - t.h) ** 2 + (d - t.d) ** 2 * 0.6 + (a - t.a) ** 2 + 0.0025 * (lh + la - 2.7) ** 2;
      if (!best || err < best.err) best = { err, lh, la };
    }
  }
  return { home: +best.lh.toFixed(2), away: +best.la.toFixed(2) };
}

// Every market we offer: code, label, how to price it, how to settle it
// settle returns 'won' | 'lost' | 'void'
function marketDefs(home, away) {
  const W = (fn) => (h, a) => (fn(h, a) ? 'won' : 'lost');
  return [
    { code: '1', group: 'Match result', label: `${home} to win`, p: (g) => sum(g, (h, a) => h > a), settle: W((h, a) => h > a) },
    { code: 'X', group: 'Match result', label: 'Draw', p: (g) => sum(g, (h, a) => h === a), settle: W((h, a) => h === a) },
    { code: '2', group: 'Match result', label: `${away} to win`, p: (g) => sum(g, (h, a) => h < a), settle: W((h, a) => h < a) },
    { code: '1X', group: 'Double chance', label: `${home} or draw`, p: (g) => sum(g, (h, a) => h >= a), settle: W((h, a) => h >= a) },
    { code: 'X2', group: 'Double chance', label: `${away} or draw`, p: (g) => sum(g, (h, a) => h <= a), settle: W((h, a) => h <= a) },
    { code: '12', group: 'Double chance', label: 'Either team to win (no draw)', p: (g) => sum(g, (h, a) => h !== a), settle: W((h, a) => h !== a) },
    { code: 'DNB1', group: 'Draw no bet', label: `${home} (draw no bet)`, p: (g) => { const w = sum(g, (h, a) => h > a), l = sum(g, (h, a) => h < a); return w / (w + l); }, settle: (h, a) => (h === a ? 'void' : h > a ? 'won' : 'lost') },
    { code: 'DNB2', group: 'Draw no bet', label: `${away} (draw no bet)`, p: (g) => { const w = sum(g, (h, a) => h < a), l = sum(g, (h, a) => h > a); return w / (w + l); }, settle: (h, a) => (h === a ? 'void' : h < a ? 'won' : 'lost') },
    { code: 'O1.5', group: 'Total goals', label: 'Over 1.5 goals', p: (g) => sum(g, (h, a) => h + a >= 2), settle: W((h, a) => h + a >= 2) },
    { code: 'U1.5', group: 'Total goals', label: 'Under 1.5 goals', p: (g) => sum(g, (h, a) => h + a <= 1), settle: W((h, a) => h + a <= 1) },
    { code: 'O2.5', group: 'Total goals', label: 'Over 2.5 goals', p: (g) => sum(g, (h, a) => h + a >= 3), settle: W((h, a) => h + a >= 3) },
    { code: 'U2.5', group: 'Total goals', label: 'Under 2.5 goals', p: (g) => sum(g, (h, a) => h + a <= 2), settle: W((h, a) => h + a <= 2) },
    { code: 'O3.5', group: 'Total goals', label: 'Over 3.5 goals', p: (g) => sum(g, (h, a) => h + a >= 4), settle: W((h, a) => h + a >= 4) },
    { code: 'U3.5', group: 'Total goals', label: 'Under 3.5 goals', p: (g) => sum(g, (h, a) => h + a <= 3), settle: W((h, a) => h + a <= 3) },
    { code: 'GG', group: 'Both teams to score', label: 'Both teams to score', p: (g) => sum(g, (h, a) => h > 0 && a > 0), settle: W((h, a) => h > 0 && a > 0) },
    { code: 'NG', group: 'Both teams to score', label: 'Not both teams to score', p: (g) => sum(g, (h, a) => h === 0 || a === 0), settle: W((h, a) => h === 0 || a === 0) },
    { code: 'H0.5', group: 'Team goals', label: `${home} to score`, p: (g) => sum(g, (h) => h >= 1), settle: W((h) => h >= 1) },
    { code: 'A0.5', group: 'Team goals', label: `${away} to score`, p: (g) => sum(g, (h, a) => a >= 1), settle: W((h, a) => a >= 1) },
    { code: 'H1.5', group: 'Team goals', label: `${home} over 1.5 goals`, p: (g) => sum(g, (h) => h >= 2), settle: W((h) => h >= 2) },
    { code: 'A1.5', group: 'Team goals', label: `${away} over 1.5 goals`, p: (g) => sum(g, (h, a) => a >= 2), settle: W((h, a) => a >= 2) },
    { code: '1&O1.5', group: 'Combos', label: `${home} to win & over 1.5 goals`, p: (g) => sum(g, (h, a) => h > a && h + a >= 2), settle: W((h, a) => h > a && h + a >= 2) },
    { code: '2&O1.5', group: 'Combos', label: `${away} to win & over 1.5 goals`, p: (g) => sum(g, (h, a) => h < a && h + a >= 2), settle: W((h, a) => h < a && h + a >= 2) },
    { code: '1X&U3.5', group: 'Combos', label: `${home} or draw & under 3.5 goals`, p: (g) => sum(g, (h, a) => h >= a && h + a <= 3), settle: W((h, a) => h >= a && h + a <= 3) },
    { code: 'X2&U3.5', group: 'Combos', label: `${away} or draw & under 3.5 goals`, p: (g) => sum(g, (h, a) => h <= a && h + a <= 3), settle: W((h, a) => h <= a && h + a <= 3) },
  ];
}

// Major international bookmakers we compare (matched by name in the odds feed)
const FEATURED = ['1xBet', 'Bet365', 'Pinnacle', 'Betway', 'Bwin', 'Unibet', 'William Hill', 'Marathonbet', 'Betano', '10Bet', 'Betfair', '888Sport', '22Bet', 'Betsson'];
const featuredName = (name) => FEATURED.find((f) => f.toLowerCase().replace(/\s/g, '') === String(name).toLowerCase().replace(/\s/g, ''));

// Map one bookmaker's bets to our market codes
function bookOddsMap(bets) {
  const m = {};
  const get = (name) => bets?.find((b) => b.name === name)?.values || [];
  for (const v of get('Match Winner')) m[{ Home: '1', Draw: 'X', Away: '2' }[v.value]] = Number(v.odd);
  for (const v of get('Double Chance')) m[{ 'Home/Draw': '1X', 'Draw/Away': 'X2', 'Home/Away': '12' }[v.value]] = Number(v.odd);
  for (const v of get('Home/Away')) m[{ Home: 'DNB1', Away: 'DNB2' }[v.value]] = Number(v.odd);
  for (const v of get('Both Teams Score')) m[{ Yes: 'GG', No: 'NG' }[v.value]] = Number(v.odd);
  for (const v of get('Goals Over/Under')) { const [side, line] = String(v.value).split(' '); if (['1.5', '2.5', '3.5'].includes(line)) m[(side === 'Over' ? 'O' : 'U') + line] = Number(v.odd); }
  for (const v of get('Total - Home')) { const [side, line] = String(v.value).split(' '); if (side === 'Over' && ['0.5', '1.5'].includes(line)) m['H' + line] = Number(v.odd); }
  for (const v of get('Total - Away')) { const [side, line] = String(v.value).split(' '); if (side === 'Over' && ['0.5', '1.5'].includes(line)) m['A' + line] = Number(v.odd); }
  delete m.undefined;
  for (const k of Object.keys(m)) if (!(m[k] > 1)) delete m[k];
  return m;
}

// All bookmakers in an odds response -> { code: { 'Bet365': 1.55, '1xBet': 1.58, ... } }
function collectBookOdds(bookmakers) {
  const byCode = {};
  for (const b of bookmakers || []) {
    const name = featuredName(b.name);
    if (!name) continue;
    const m = bookOddsMap(b.bets);
    for (const [code, odd] of Object.entries(m)) (byCode[code] = byCode[code] || {})[name] = odd;
  }
  return byCode;
}

// ---------- market (bookmaker) probabilities ----------
// Research basis: closing odds of sharp bookmakers (Pinnacle above all) are the most accurate public
// football forecasts. We remove the bookmaker margin: power method for 3-way markets, proportional
// (multiplicative) for 2-way markets, using Pinnacle when it prices the market, else the median of books.
const SETS = [['1', 'X', '2'], ['O1.5', 'U1.5'], ['O2.5', 'U2.5'], ['O3.5', 'U3.5'], ['GG', 'NG'], ['DNB1', 'DNB2']];
function devigPower(odds) {
  const q = odds.map((o) => 1 / o);
  let lo = 0.5, hi = 3;
  for (let i = 0; i < 60; i++) { const k = (lo + hi) / 2; const s = q.reduce((t, x) => t + x ** k, 0); if (s > 1) lo = k; else hi = k; }
  const k = (lo + hi) / 2; return q.map((x) => x ** k);
}
function devigMult(odds) { const q = odds.map((o) => 1 / o); const s = q.reduce((a, b) => a + b, 0); return q.map((x) => x / s); }
const median = (a) => { const b = a.slice().sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

function marketProbs(bookOdds) {
  const out = {};
  for (const set of SETS) {
    const books = new Set(); set.forEach((c) => Object.keys(bookOdds[c] || {}).forEach((b) => books.add(b)));
    const perBook = [];
    for (const b of books) {
      const odds = set.map((c) => bookOdds[c]?.[b]);
      if (odds.every((o) => o > 1)) perBook.push({ b, p: set.length === 3 ? devigPower(odds) : devigMult(odds) });
    }
    if (!perBook.length) continue;
    const pin = perBook.find((x) => x.b === 'Pinnacle');
    const probs = pin ? pin.p : set.map((_, i) => median(perBook.map((x) => x.p[i])));
    const norm = probs.reduce((a, b) => a + b, 0);
    set.forEach((c, i) => { out[c] = probs[i] / norm; });
    out._sources = (out._sources || 0) + perBook.length;
    if (pin) out._pinnacle = true;
  }
  if (out['1'] != null) { out['1X'] = out['1'] + out.X; out.X2 = out.X + out['2']; out['12'] = out['1'] + out['2']; }
  return out;
}

// All markets for one fixture, priced; probs = 1X2 percentages
// Three independent views of every market, then a weighted consensus:
//   market  = sharp bookmaker prices with the margin removed (Pinnacle first)
//   ours    = Pitchwise's own Dixon–Coles ratings model (scripts/model.js)
//   api     = the data provider's prediction (1X2) turned into a score grid
// Weights: with market prices 50% market / 35% ours / 15% provider; without: 65% ours / 35% provider.
// Cross-league games (cups, Europe) lean less on our ratings. `agree` = all views within 7 points.
function priceMarkets(f, bookOdds = {}, ours = null) {
  const mk = marketProbs(bookOdds || {});
  const apiXg = fitGoals(f.probs);
  const gApi = scoreGrid(apiXg.home, apiXg.away);
  const gOurs = ours ? require('./model').dcGrid(ours.lh, ours.la) : null;
  const wOurs = ours ? (ours.cross ? 0.2 : 0.35) : 0;
  const defs = marketDefs(f.home, f.away);
  const apiP = (d) => {
    // keep the provider's own 1X2 for the result family
    const P = f.probs;
    switch (d.code) {
      case '1': return P.home; case 'X': return P.draw; case '2': return P.away;
      case '1X': return P.home + P.draw; case 'X2': return P.away + P.draw; case '12': return P.home + P.away;
      case 'DNB1': return (P.home / (P.home + P.away)) * 100; case 'DNB2': return (P.away / (P.home + P.away)) * 100;
      default: return d.p(gApi) * 100;
    }
  };
  const out = [];
  for (const d of defs) {
    const pA = apiP(d);
    const pO = gOurs ? d.p(gOurs) * 100 : null;
    const pM = mk[d.code] != null ? mk[d.code] * 100 : null;
    let p;
    if (pM != null) {
      const wo = pO != null ? wOurs : 0;
      p = (0.5 * pM + wo * (pO ?? 0) + 0.15 * pA) / (0.5 + wo + 0.15);
    } else if (pO != null) {
      const wo = ours.cross ? 0.45 : 0.65;
      p = wo * pO + (1 - wo) * pA;
    } else p = pA;
    p = Math.min(99, Math.max(1, p));
    const views = [pA, pO, pM].filter((x) => x != null);
    const agree = views.length >= 2 && Math.min(...views) >= p - 7;
    const fair = +(100 / p).toFixed(2);
    const books = bookOdds[d.code] && typeof bookOdds[d.code] === 'object' ? bookOdds[d.code] : null;
    let bestBook = null, book = null;
    if (books) for (const [name, o] of Object.entries(books)) if (!book || o > book) { book = o; bestBook = name; }
    const source = [pM != null ? (mk._pinnacle ? 'Pinnacle market' : 'bookmaker market') : null, pO != null ? 'our ratings' : null, 'provider'].filter(Boolean).join(' + ');
    out.push({ code: d.code, group: d.group, label: d.label, probability: +p.toFixed(1), pOurs: pO != null ? +pO.toFixed(1) : null, pApi: +pA.toFixed(1), pMarket: pM != null ? +pM.toFixed(1) : null, agree, source, fairOdds: fair, bookOdds: book, bestBook, books, odds: book || fair, value: book ? +((p / 100) * book - 1).toFixed(3) : null });
  }
  const get = (c) => out.find((m) => m.code === c).probability;
  const probs = { home: get('1'), draw: get('X'), away: get('2') };
  const xg = ours ? { home: +ours.lh.toFixed(2), away: +ours.la.toFixed(2) } : apiXg;
  return { xg, markets: out, probs, marketBacked: mk['1'] != null, oursBacked: !!ours };
}

function settle(code, home, away, hg, ag) {
  const d = marketDefs(home, away).find((x) => x.code === code);
  return d ? d.settle(hg, ag) : 'void';
}

module.exports = { marketProbs, devigPower, priceMarkets, settle, bookOddsMap, collectBookOdds, fitGoals, FEATURED };
