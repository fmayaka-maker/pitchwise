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
function priceMarkets(f, bookOdds = {}) {
  // bookOdds: { code: { bookmaker: odds } }
  // Blend: 70% market consensus (when bookmakers price the market), 30% our score model
  const mk = marketProbs(bookOdds || {});
  const base = mk['1'] != null ? { home: (0.7 * mk['1'] + 0.3 * f.probs.home / 100) * 100, draw: (0.7 * mk.X + 0.3 * f.probs.draw / 100) * 100, away: (0.7 * mk['2'] + 0.3 * f.probs.away / 100) * 100 } : f.probs;
  f = { ...f, probs: base };
  const xg = fitGoals(f.probs);
  const g = scoreGrid(xg.home, xg.away);
  const out = [];
  for (const d of marketDefs(f.home, f.away)) {
    let p = d.p(g) * 100;
    if (d.code === '1') p = f.probs.home; else if (d.code === 'X') p = f.probs.draw; else if (d.code === '2') p = f.probs.away; // keep the source's own 1X2
    else if (d.code === '1X') p = f.probs.home + f.probs.draw; else if (d.code === 'X2') p = f.probs.away + f.probs.draw; else if (d.code === '12') p = f.probs.home + f.probs.away;
    else if (d.code === 'DNB1') p = (f.probs.home / (f.probs.home + f.probs.away)) * 100; else if (d.code === 'DNB2') p = (f.probs.away / (f.probs.home + f.probs.away)) * 100;
    if (mk[d.code] != null && !['1', 'X', '2', '1X', 'X2', '12'].includes(d.code)) p = 0.7 * mk[d.code] * 100 + 0.3 * p; // 1X2 family already blended above
    p = Math.min(99, Math.max(1, p));
    const fair = +(100 / p).toFixed(2);
    const books = bookOdds[d.code] && typeof bookOdds[d.code] === 'object' ? bookOdds[d.code] : null;
    let bestBook = null, book = null;
    if (books) for (const [name, o] of Object.entries(books)) if (!book || o > book) { book = o; bestBook = name; }
    out.push({ code: d.code, group: d.group, label: d.label, probability: +p.toFixed(1), source: mk[d.code] != null ? (mk._pinnacle ? 'market+model (Pinnacle)' : 'market+model') : 'model', fairOdds: fair, bookOdds: book, bestBook, books, odds: book || fair, value: book ? +((p / 100) * book - 1).toFixed(3) : null });
  }
  return { xg, markets: out, probs: base, marketBacked: mk['1'] != null };
}

function settle(code, home, away, hg, ag) {
  const d = marketDefs(home, away).find((x) => x.code === code);
  return d ? d.settle(hg, ag) : 'void';
}

module.exports = { marketProbs, devigPower, priceMarkets, settle, bookOddsMap, collectBookOdds, fitGoals, FEATURED };
