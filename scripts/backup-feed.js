// Backup games feed when API-Football can't be used (no key, account suspended, plan limit).
// Source: football-data.co.uk/fixtures.csv — free, no key. It lists the next round of the main
// European leagues with bookmaker odds (Bet365, Pinnacle and the market average).
// Limits: it covers coming rounds only (often weekends), has no live scores, and the site cannot
// settle slips made from it automatically.
const { devigPower } = require('./markets');

const DIVS = {
  E0: 'Premier League', E1: 'Championship', SP1: 'LaLiga', I1: 'Serie A', D1: 'Bundesliga', F1: 'Ligue 1',
  N1: 'Eredivisie', P1: 'Primeira Liga', T1: 'Süper Lig', B1: 'Belgian Pro League', SC0: 'Scottish Premiership',
  // lower divisions, so midweek rounds still give games
  E2: 'League One', E3: 'League Two', EC: 'National League', D2: '2. Bundesliga', SP2: 'LaLiga 2', I2: 'Serie B', F2: 'Ligue 2',
  SC1: 'Scottish Championship', SC2: 'Scottish League One', SC3: 'Scottish League Two', G1: 'Greek Super League',
};

// CSV line -> fields (handles quoted fields)
function splitCsv(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}

// "26/12/2026" + "15:00" in London time -> ISO UTC
function londonToUtc(date, time) {
  const [d, m, y0] = String(date).split('/').map(Number);
  const y = y0 < 100 ? 2000 + y0 : y0;
  const [hh, mm] = String(time || '15:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(guess));
  const lh = Number(parts.find((p) => p.type === 'hour').value) % 24, lm = Number(parts.find((p) => p.type === 'minute').value);
  const offsetMin = ((lh * 60 + lm) - (hh * 60 + mm) + 1440) % 1440; // 0 in winter, 60 in summer
  return new Date(guess - (offsetMin > 720 ? offsetMin - 1440 : offsetMin) * 60e3).toISOString();
}

const num = (v) => { const n = Number(v); return n > 1 ? n : null; };

function parseFixtures(text, now = new Date(), daysAhead = 3) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const head = splitCsv(lines[0]).map((s) => s.trim());
  const col = (row, name) => { const i = head.indexOf(name); return i < 0 ? '' : row[i]; };
  const until = now.getTime() + daysAhead * 864e5;
  const out = [];
  for (const line of lines.slice(1)) {
    const r = splitCsv(line);
    const league = DIVS[col(r, 'Div')];
    if (!league) continue;
    const home = col(r, 'HomeTeam'), away = col(r, 'AwayTeam');
    if (!home || !away || !col(r, 'Date')) continue;
    const kickoff = londonToUtc(col(r, 'Date'), col(r, 'Time'));
    const t = new Date(kickoff).getTime();
    if (!(t > now.getTime()) || t > until) continue;
    // bookmaker odds in the shape priceMarkets expects: { code: { book: odds } }
    const bookOdds = {};
    const put = (code, book, v) => { const o = num(v); if (o) (bookOdds[code] = bookOdds[code] || {})[book] = o; };
    for (const [book, p] of [['Bet365', 'B365'], ['Pinnacle', 'PS'], ['William Hill', 'WH'], ['Bwin', 'BW']]) {
      put('1', book, col(r, p + 'H')); put('X', book, col(r, p + 'D')); put('2', book, col(r, p + 'A'));
    }
    put('O2.5', 'Bet365', col(r, 'B365>2.5')); put('U2.5', 'Bet365', col(r, 'B365<2.5'));
    put('O2.5', 'Pinnacle', col(r, 'P>2.5')); put('U2.5', 'Pinnacle', col(r, 'P<2.5'));
    // stand-in for the data provider's view: the margin-free market average
    const avg = [num(col(r, 'AvgH')), num(col(r, 'AvgD')), num(col(r, 'AvgA'))];
    const src = avg.every(Boolean) ? avg : ['1', 'X', '2'].map((c) => bookOdds[c]?.Bet365 || bookOdds[c]?.Pinnacle);
    if (!src.every(Boolean)) continue;
    const [ph, pd, pa] = devigPower(src).map((p) => Math.round(p * 100));
    const id = `fd-${col(r, 'Div')}-${kickoff.slice(0, 10)}-${home}-${away}`.replace(/\s+/g, '_');
    out.push({ id, league, kickoff, home, away, probs: { home: ph, draw: pd, away: pa }, bookOdds, research: null });
  }
  return out.sort((a, b) => a.kickoff.localeCompare(b.kickoff));
}

async function backupData(fetchText, opts = {}) {
  const text = await fetchText('https://www.football-data.co.uk/fixtures.csv');
  const upcoming = parseFixtures(text, opts.now || new Date(), opts.daysAhead || 4);
  if (!upcoming.length) {
    const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
    console.log('backup feed: rows', Math.max(lines.length - 1, 0), '| header', (lines[0] || '').slice(0, 80), '| first', (lines[1] || '').slice(0, 60), '| last', (lines[lines.length - 1] || '').slice(0, 60));
  }
  return { upcoming, recent: [], all: [], source: 'backup' };
}

module.exports = { backupData, parseFixtures, londonToUtc, DIVS };
