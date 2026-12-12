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

// All markets for one fixture, priced; probs = 1X2 percentages
function priceMarkets(f, bookOdds = {}) {
  // bookOdds: { code: { bookmaker: odds } }
  const xg = fitGoals(f.probs);
  const g = scoreGrid(xg.home, xg.away);
  const out = [];
  for (const d of marketDefs(f.home, f.away)) {
    let p = d.p(g) * 100;
    if (d.code === '1') p = f.probs.home; else if (d.code === 'X') p = f.probs.draw; else if (d.code === '2') p = f.probs.away; // keep the source's own 1X2
    else if (d.code === '1X') p = f.probs.home + f.probs.draw; else if (d.code === 'X2') p = f.probs.away + f.probs.draw; else if (d.code === '12') p = f.probs.home + f.probs.away;
    else if (d.code === 'DNB1') p = (f.probs.home / (f.probs.home + f.probs.away)) * 100; else if (d.code === 'DNB2') p = (f.probs.away / (f.probs.home + f.probs.away)) * 100;
    p = Math.min(99, Math.max(1, p));
    const fair = +(100 / p).toFixed(2);
    const books = bookOdds[d.code] && typeof bookOdds[d.code] === 'object' ? bookOdds[d.code] : null;
    let bestBook = null, book = null;
    if (books) for (const [name, o] of Object.entries(books)) if (!book || o > book) { book = o; bestBook = name; }
    out.push({ code: d.code, group: d.group, label: d.label, probability: +p.toFixed(1), fairOdds: fair, bookOdds: book, bestBook, books, odds: book || fair, value: book ? +((p / 100) * book - 1).toFixed(3) : null });
  }
  return { xg, markets: out };
}

function settle(code, home, away, hg, ag) {
  const d = marketDefs(home, away).find((x) => x.code === code);
  return d ? d.settle(hg, ag) : 'void';
}

module.exports = { priceMarkets, settle, bookOddsMap, collectBookOdds, fitGoals, FEATURED };
