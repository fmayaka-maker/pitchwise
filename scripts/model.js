// Pitchwise's own prediction model — the method professional analysts and syndicates use.
//
// 1. Data: every result of this season and last season from football-data.co.uk (free CSVs, updated
//    twice a week), including expected goals (xG) where published.
// 2. Ratings: a Dixon–Coles style Poisson model per league. Each team gets an attack and a defence
//    rating plus a league home advantage, fitted by weighted maximum likelihood. Recent games count
//    more (time decay, half-life HALF_LIFE_DAYS). The fitting target blends real goals with xG, which
//    predicts future results better than goals alone.
// 3. Prediction: expected goals for each side -> a full score grid with the Dixon–Coles low-score
//    correction -> probabilities for every market.
// 4. Context for the "why" text: recent form, home/away scoring and conceding records.
//
// Cup and European games between teams from different leagues use a league-strength adjustment
// and carry less weight in the final blend.

const HALF_LIFE_DAYS = Number(process.env.MODEL_HALF_LIFE_DAYS || 150);
const XG_WEIGHT = Number(process.env.MODEL_XG_WEIGHT || 0.4); // share of xG in the fitting target
const RHO = -0.06; // Dixon–Coles low-score dependence (typical value)

// our league names -> football-data.co.uk codes
const FD_CODES = {
  'Premier League': 'E0', Championship: 'E1', LaLiga: 'SP1', 'Serie A': 'I1', Bundesliga: 'D1', 'Ligue 1': 'F1',
  Eredivisie: 'N1', 'Primeira Liga': 'P1', 'Süper Lig': 'T1', 'Belgian Pro League': 'B1', 'Scottish Premiership': 'SC0',
};
// relative league strength on the log-goals scale (for cross-league cup / European games)
// extra divisions, rated so jackpot games outside the main leagues still get an analysis
const EXTRA_CODES = ['E2', 'E3', 'D2', 'SP2', 'I2', 'F2', 'SC1', 'G1'];
const LEAGUE_STRENGTH = { E2: -0.55, E3: -0.7, D2: -0.42, SP2: -0.45, I2: -0.47, F2: -0.52, SC1: -0.75, G1: -0.42, E0: 0, SP1: -0.05, I1: -0.07, D1: -0.07, F1: -0.13, P1: -0.2, N1: -0.22, B1: -0.28, T1: -0.3, E1: -0.35, SC0: -0.4 };

function seasonCodes(now = new Date()) {
  const y = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1; // season starts mid-year
  const c = (a) => String(a % 100).padStart(2, '0') + String((a + 1) % 100).padStart(2, '0');
  return [c(y), c(y - 1)];
}

function parseCSV(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (lines.length < 2) return [];
  const head = lines[0].replace(/^\uFEFF/, '').split(',');
  const idx = (k) => head.indexOf(k);
  const iD = idx('Date'), iH = idx('HomeTeam'), iA = idx('AwayTeam'), iHG = idx('FTHG'), iAG = idx('FTAG'), iHX = idx('HxG'), iAX = idx('AxG');
  const out = [];
  for (const line of lines.slice(1)) {
    const c = line.split(',');
    const hg = Number(c[iHG]), ag = Number(c[iAG]);
    if (!c[iH] || !c[iA] || !Number.isFinite(hg) || c[iHG] === '') continue;
    const [d, m, y] = String(c[iD]).split('/');
    const year = y && y.length === 2 ? '20' + y : y;
    const date = new Date(`${year}-${m}-${d}T12:00:00Z`);
    if (isNaN(date)) continue;
    const hx = iHX >= 0 && c[iHX] !== '' ? Number(c[iHX]) : null, ax = iAX >= 0 && c[iAX] !== '' ? Number(c[iAX]) : null;
    out.push({ date, home: c[iH].trim(), away: c[iA].trim(), hg, ag, hx: Number.isFinite(hx) ? hx : null, ax: Number.isFinite(ax) ? ax : null });
  }
  return out;
}

// Weighted Poisson fit (Maher / Dixon–Coles ratings) by iterative proportional updates
function fitLeague(matches, now = Date.now()) {
  const teams = [...new Set(matches.flatMap((m) => [m.home, m.away]))];
  const att = Object.fromEntries(teams.map((t) => [t, 0])), def = Object.fromEntries(teams.map((t) => [t, 0]));
  let home = 0.25;
  const rows = matches.map((m) => {
    const ageDays = (now - m.date.getTime()) / 864e5;
    const w = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    const yh = m.hx != null ? (1 - XG_WEIGHT) * m.hg + XG_WEIGHT * m.hx : m.hg;
    const ya = m.ax != null ? (1 - XG_WEIGHT) * m.ag + XG_WEIGHT * m.ax : m.ag;
    return { ...m, w, yh, ya };
  });
  for (let it = 0; it < 60; it++) {
    // attack: goals scored / expected given opponents
    for (const t of teams) {
      let num = 0, den = 0;
      for (const r of rows) {
        if (r.home === t) { num += r.w * r.yh; den += r.w * Math.exp(home + def[r.away]); }
        else if (r.away === t) { num += r.w * r.ya; den += r.w * Math.exp(def[r.home]); }
      }
      if (den > 0 && num > 0) att[t] = Math.log(num / den);
    }
    const ma = teams.reduce((s, t) => s + att[t], 0) / teams.length;
    teams.forEach((t) => { att[t] -= ma; });
    // defence: goals conceded / expected given opponents' attack
    for (const t of teams) {
      let num = 0, den = 0;
      for (const r of rows) {
        if (r.home === t) { num += r.w * r.ya; den += r.w * Math.exp(att[r.away]); }
        else if (r.away === t) { num += r.w * r.yh; den += r.w * Math.exp(home + att[r.home]); }
      }
      if (den > 0 && num > 0) def[t] = Math.log(num / den);
    }
    // home advantage
    let hn = 0, hd = 0;
    for (const r of rows) { hn += r.w * r.yh; hd += r.w * Math.exp(att[r.home] + def[r.away]); }
    if (hd > 0) home = Math.log(hn / hd);
  }
  // shrink teams with few recent games towards average (stability for promoted sides)
  const games = Object.fromEntries(teams.map((t) => [t, rows.filter((r) => r.home === t || r.away === t).reduce((s, r) => s + r.w, 0)]));
  for (const t of teams) { const k = games[t] / (games[t] + 4); att[t] *= k; def[t] *= k; }

  // context for explanations (current season only = last 365 days)
  const recent = matches.filter((m) => now - m.date.getTime() < 365 * 864e5).sort((a, b) => b.date - a.date);
  const info = {};
  for (const t of teams) {
    const mine = recent.filter((m) => m.home === t || m.away === t);
    const res = (m) => { const f = m.home === t ? m.hg : m.ag, a = m.home === t ? m.ag : m.hg; return f > a ? 'W' : f < a ? 'L' : 'D'; };
    const homeG = recent.filter((m) => m.home === t).slice(0, 10), awayG = recent.filter((m) => m.away === t).slice(0, 10);
    info[t] = {
      form: mine.slice(0, 5).map(res).join(''),
      homeScored: homeG.filter((m) => m.hg > 0).length, homeGames: homeG.length, homeGF: avg(homeG.map((m) => m.hg)), homeGA: avg(homeG.map((m) => m.ag)),
      awayScored: awayG.filter((m) => m.ag > 0).length, awayGames: awayG.length, awayGF: avg(awayG.map((m) => m.ag)), awayGA: avg(awayG.map((m) => m.hg)),
    };
  }
  return { home: +home.toFixed(4), att, def, info, matches: rows.length };
}
const avg = (a) => (a.length ? +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(2) : null);

// ---------- team-name matching (football-data short names vs API-Football full names) ----------
const STOP = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'as', 'ssc', 'club', 'cd', 'ud', 'rc', 'rcd', 'sv', 'vfb', 'vfl', 'tsg', 'fsv', 'bc', 'us', 'sd', 'calcio', 'de', 'la', 'the', 'and', 'cp', 'sk', 'fk', 'kv', 'krc', 'rsc', 'royal', '1899', '1907', '1909', '04', '05', '1', 'hotspur', 'albion', 'hove', 'wanderers']);
const ALIAS = {
  'man united': 'manchester united', 'man city': 'manchester city', "nott'm forest": 'nottingham forest', 'nottm forest': 'nottingham forest',
  wolves: 'wolverhampton', spurs: 'tottenham', 'sheffield weds': 'sheffield wednesday', 'sheffield utd': 'sheffield united',
  'west brom': 'west bromwich', 'qpr': 'queens park rangers', "m'gladbach": 'monchengladbach', 'ein frankfurt': 'eintracht frankfurt',
  'fc koln': 'koln', '1 fc cologne': 'koln', 'fc cologne': 'koln', cologne: 'koln', '1 fc koln': 'koln', 'bayern munich': 'bayern munchen', 'ath madrid': 'atletico madrid', 'ath bilbao': 'athletic', 'sociedad': 'real sociedad',
  'betis': 'real betis', 'celta': 'celta vigo', 'espanol': 'espanyol', 'la coruna': 'deportivo la coruna', 'paris sg': 'paris saint germain',
  'st etienne': 'saint etienne', 'inter': 'inter', 'milan': 'ac milan', 'sp lisbon': 'sporting', 'sp braga': 'braga', 'psv eindhoven': 'psv', 'vitoria sc': 'guimaraes', 'vitoria guimaraes': 'guimaraes', 'kvc westerlo': 'westerlo', 'borussia monchengladbach': 'monchengladbach', 'borussia dortmund': 'dortmund', 'rb leipzig': 'leipzig', 'vfl bochum': 'bochum', '1 fc magdeburg': 'magdeburg', 'fc schalke 04': 'schalke 04', 'olympiakos piraeus': 'olympiakos',
};
const strip = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s) => { const a = ALIAS[strip(s)] || strip(s); return a.replace(/'/g, '').split(' ').filter((t) => t && !STOP.has(t)).map((t) => t.replace(/^utd$/, 'united')); };
// generic words never decide a match on their own ("City", "United"...)
const GENERIC = new Set(['deportivo', 'city', 'united', 'town', 'county', 'real', 'athletic', 'sporting', 'olympique', 'racing', 'stade', 'dynamo', 'rovers', 'rangers', 'athletico']);
function matchTeam(name, candidates) {
  const tk = tokens(name);
  const sig = tk.filter((t) => !GENERIC.has(t));
  let best = null, bestScore = 0;
  for (const c of candidates) {
    const ck = tokens(c);
    if (!ck.length || !tk.length) continue;
    const same = (t, x) => t === x || (x.length >= 6 && t.length >= 6 && (x.startsWith(t) || t.startsWith(x)));
    const csig = ck.filter((t) => !GENERIC.has(t));
    const hits = csig.filter((t) => sig.some((x) => same(t, x))).length;
    if (!hits && csig.length) continue; // needs at least one distinctive word in common
    const all = ck.filter((t) => tk.some((x) => same(t, x))).length;
    let score = all / new Set([...ck, ...tk]).size;
    if (sig[0] && csig[0] && same(sig[0], csig[0])) score += 0.3; // same leading name ("Espanyol Barcelona" -> Espanyol)
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return bestScore >= 0.34 ? best : null;
}

// ---------- prediction ----------
const MAXG = 10;
const fact = [1]; for (let i = 1; i <= MAXG; i++) fact[i] = fact[i - 1] * i;
const pois = (k, l) => Math.exp(-l) * l ** k / fact[k];
function dcGrid(lh, la, rho = RHO) {
  const g = [];
  let tot = 0;
  for (let h = 0; h <= MAXG; h++) {
    g[h] = [];
    for (let a = 0; a <= MAXG; a++) {
      let p = pois(h, lh) * pois(a, la);
      if (h === 0 && a === 0) p *= 1 - lh * la * rho;
      else if (h === 0 && a === 1) p *= 1 + lh * rho;
      else if (h === 1 && a === 0) p *= 1 + la * rho;
      else if (h === 1 && a === 1) p *= 1 - rho;
      g[h][a] = Math.max(p, 0); tot += g[h][a];
    }
  }
  for (let h = 0; h <= MAXG; h++) for (let a = 0; a <= MAXG; a++) g[h][a] /= tot;
  return g;
}

// find a team in any rated league: { code, name }
function locate(models, name, preferCode) {
  const order = preferCode ? [preferCode, ...Object.keys(models).filter((c) => c !== preferCode)] : Object.keys(models);
  for (const code of order) {
    const m = models[code];
    if (!m) continue;
    const hit = matchTeam(name, Object.keys(m.att));
    if (hit) return { code, name: hit };
  }
  return null;
}

// expected goals for a fixture, or null when a team isn't rated
function predict(models, league, home, away) {
  const code = FD_CODES[league];
  const h = locate(models, home, code), a = locate(models, away, code);
  if (!h || !a) return null;
  const mh = models[h.code], ma = models[a.code];
  const cross = h.code !== a.code;
  const sh = cross ? LEAGUE_STRENGTH[h.code] ?? -0.3 : 0, sa = cross ? LEAGUE_STRENGTH[a.code] ?? -0.3 : 0;
  const homeAdv = cross ? 0.22 : mh.home;
  const lh = Math.exp(homeAdv + mh.att[h.name] + sh + ma.def[a.name] - sa);
  const la = Math.exp(ma.att[a.name] + sa + mh.def[h.name] - sh);
  return {
    lh: +lh.toFixed(3), la: +la.toFixed(3), cross,
    home: { name: h.name, ...mh.info[h.name] }, away: { name: a.name, ...ma.info[a.name] },
  };
}

// Download, fit and return { models, fittedAt, leagues }
async function buildModels(fetchText) {
  const [cur, prev] = seasonCodes();
  const models = {};
  const leagues = [];
  for (const code of [...Object.values(FD_CODES), ...EXTRA_CODES]) {
    try {
      const rows = [];
      for (const season of [cur, prev]) {
        const text = await fetchText(`https://www.football-data.co.uk/mmz4281/${season}/${code}.csv`).catch(() => '');
        rows.push(...parseCSV(text));
      }
      if (rows.length < 30) continue;
      // only teams in the current season matter, but last season's games inform their ratings
      models[code] = fitLeague(rows);
      leagues.push(`${code}:${rows.length}`);
    } catch (e) { /* skip league */ }
  }
  return { models, fittedAt: new Date().toISOString(), leagues };
}

module.exports = { buildModels, predict, dcGrid, parseCSV, fitLeague, matchTeam, FD_CODES };
