'use strict';
// Free website edition (GitHub Pages): data comes from ./data/*.json, refreshed by GitHub Actions.
(function () {
  // static-host fallback (on Cloudflare /api/plans answers with the same list)
  const TIERS = [
    { id: 'gold', name: 'Gold', rank: 3, about: '3–4 teams, each at odds 2.00–2.60 and rated about 48%+ likely (the highest chance at these odds)' },
    { id: 'silver', name: 'Silver', rank: 2, about: '3–4 teams, each at odds 2.00–3.00 and rated 45%+ likely' },
    { id: 'bronze', name: 'Bronze', rank: 1, about: '3–4 teams, each at odds 2.00–3.60 and rated 40%+ likely: the biggest payouts' }];
  const PRICES = { bronze: [299, 999, 7499], silver: [499, 1699, 12999], gold: [799, 2699, 19999] };
  const PLANS = Object.entries(PRICES).flatMap(([t, p]) => [['week', 7, '1 week'], ['month', 30, '1 month'], ['year', 365, '12 months']].map(([per, days, label], i) => ({ id: `${t}-${per}`, tier: t, period: per, name: `${t[0].toUpperCase() + t.slice(1)} · ${label}`, days, kes: p[i] })));
  const real = window.fetch.bind(window);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const bust = () => '?t=' + Math.floor(Date.now() / 6e4);
  // On Cloudflare the /api routes are real (payments, Premium). On a static host they don't exist.
  async function server(u, opts) {
    try {
      const r = await real(u, opts);
      if (r.status === 404 || r.status === 405 || !(r.headers.get('content-type') || '').includes('json')) return null;
      return r;
    } catch (e) { return null; }
  }
  // a data file as JSON, or null when it is missing or not JSON (a missing path can return the app page)
  async function dataFile(file, opts) {
    try {
      const r = await real(file + bust(), { cache: 'no-store', credentials: 'same-origin', ...(opts || {}) });
      if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) return null;
      return await r.json();
    } catch (e) { return null; }
  }
  window.fetch = async function (url, opts) {
    const u = String(url);
    if (!u.startsWith('/api/')) return real(url, opts);
    if (u === '/api/picks') {
      const me = await server('/api/me', { credentials: 'same-origin' });
      const user = me ? (await me.json()).user : null;
      // members: their tier's file, then the full premium file (Gold), then the public file
      const files = user && user.premium ? [`data/premium-${user.tier || 'gold'}.json`, ...(user.tier === 'gold' || !user.tier ? ['data/premium.json'] : []), 'data/picks.json'] : ['data/picks.json'];
      // booking codes: free slips (public file), plus each paid tier the member has (members-only files)
      const RANKS = { bronze: 1, silver: 2, gold: 3 };
      const myRank = user && user.premium ? RANKS[user.tier || 'gold'] || 0 : 0;
      // the day's hand-picked set for each tier the member has, with booking codes (members-only files)
      const tierTips = {};
      await Promise.all(Object.keys(RANKS).filter((t) => RANKS[t] <= myRank).map(async (t) => {
        tierTips[t] = (await dataFile(`data/premium-tips-${t}.json`)) || (t === 'gold' ? await dataFile('data/premium-gold-tips.json') : null);
      }));
      const goldTips = tierTips.gold || null;
      const codeFiles = ['data/slip-codes.json', ...Object.keys(RANKS).filter((t) => RANKS[t] <= myRank).map((t) => `data/premium-codes-${t}.json`)];
      const slipCodes = (await Promise.all(codeFiles.map((f) => dataFile(f)))).flatMap((c) => (c && Array.isArray(c.slips) ? c.slips : []));
      for (const f of files) { const d = await dataFile(f); if (d) return json({ ...d, user, goldTips, tierTips, slipCodes }); }
      return json({ error: 'unavailable' }, 503);
    }
    if (u === '/api/scores') {
      const live = await server('/api/scores');
      if (live) return live;
      return json((await dataFile('data/scores.json')) || { fixtures: [] });
    }
    if (u === '/api/results' || u === '/api/fx' || u === '/api/jackpot') {
      const d = await dataFile('data/' + u.slice(5) + '.json');
      return d ? json(d) : json({ error: 'unavailable' }, 503);
    }
    const r = await server(u, opts);
    if (r) return r;
    if (u === '/api/plans') return json({ tiers: TIERS, plans: PLANS, methods: { paystack: false } });
    if (u === '/api/stats' || u === '/api/hit') return json({ total: 0, today: { visitors: 0, views: 0 }, countries: [] });
    if (u === '/api/me') return json({ user: null });
    return json({ error: 'Payments open soon.' }, 503);
  };
})();
// Pitchwise web app — plain JS, no build step.

// ---------- currency (KES, USD, EUR) ----------
const CUR = {
  KES: { sym: 'KSh ', dp: 0, step: 50, stake: 100 },
  USD: { sym: 'US$', dp: 2, step: 1, stake: 5 },
  EUR: { sym: '€', dp: 2, step: 1, stake: 5 },
};
const FX_DEFAULT = { rates: { USD: 1, KES: 129.5, EUR: 0.906 }, source: 'saved', date: '2026-12-12' };
function defaultCur() {
  try { const c = localStorage.getItem('pw_cur'); if (CUR[c]) return c; } catch (e) {}
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  return tz === 'Africa/Nairobi' ? 'KES' : tz.startsWith('Europe/') ? 'EUR' : 'USD';
}
function conv(amount, from, to) { const r = (S.fx || FX_DEFAULT).rates; return (amount / r[from]) * r[to]; }
function money(amount, cur) {
  const c = CUR[cur];
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, currencyDisplay: 'symbol', minimumFractionDigits: c.dp, maximumFractionDigits: c.dp }).format(Number(amount) || 0); }
  catch (e) { return c.sym + Number(amount).toLocaleString(undefined, { minimumFractionDigits: c.dp, maximumFractionDigits: c.dp }); }
}
function setCur(c) { S.cur = c; S.stake = null; try { localStorage.setItem('pw_cur', c); } catch (e) {} document.getElementById('curSel').value = c; route(); }

const S = { cur: defaultCur(), fx: null, stake: null, user: null, picks: null, results: null, plans: null, league: 'All', resultsLeague: null, plan: 'gold-month', tier: 'gold', period: 'month', method: null, stats: null };
const LEAGUES = ['All', 'Champions League', 'Premier League', 'LaLiga', 'Serie A', 'Bundesliga', 'Ligue 1'];
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
// short time-zone name for labels, e.g. EAT or GMT+3
const TZ_ABBR = (() => { try { return new Intl.DateTimeFormat('en', { timeZone: TZ, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value || ''; } catch (e) { return ''; } })();

// ---------- helpers ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}
const ICONS = {
  lock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  cross: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  tick: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  crown: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#7FA8FF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"/></svg>',
};
const icon = (name) => { const s = h('span', { style: 'display:inline-flex' }); s.innerHTML = ICONS[name]; return s; };
const hue = (name) => [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const teamColor = (name) => `hsl(${hue(name)} 60% 30%)`;
const abbr = (name) => name.replace(/^(FC|AS|SSC|AC|RC|CA|SC|1\.|TSG|VfB|OGC|AFC|US|AJ)\s+/i, '').slice(0, 3).toUpperCase();
const pct = (n) => Math.round(n) + '%';
const odds = (n) => Number(n).toFixed(2);

function when(iso) {
  const d = new Date(iso), now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
  const day = (x) => x.toLocaleDateString('en-CA', { timeZone: TZ });
  const tomorrow = new Date(now.getTime() + 864e5);
  if (d < now) return 'Live / started';
  if (day(d) === day(now)) return 'Today ' + time;
  if (day(d) === day(tomorrow)) return 'Tomorrow ' + time;
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ }) + ' ' + time;
}

async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body && JSON.stringify(opts.body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'Something went wrong. Please try again.');
  return json;
}

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3200);
}

const view = () => document.getElementById('view');
function mount(...nodes) { const v = view(); v.replaceChildren(...nodes); }

// ---------- dates ----------
function fmtDay(iso) {
  const d = new Date(iso), now = new Date(), key = (x) => x.toLocaleDateString('en-CA', { timeZone: TZ });
  const t = new Date(now.getTime() + 864e5), y = new Date(now.getTime() - 864e5);
  const label = d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ });
  return key(d) === key(now) ? 'Today · ' + label : key(d) === key(t) ? 'Tomorrow · ' + label : key(d) === key(y) ? 'Yesterday · ' + label : label;
}
const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
const fmtDT = (iso) => new Date(iso).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ }) + ' · ' + fmtTime(iso);

// ---------- live scores → instant ticks ----------
const LIVE_ST = ['1H', 'HT', '2H', 'ET', 'BT', 'P', 'LIVE', 'INT'], DONE_ST = ['FT', 'AET', 'PEN'], VOID_ST = ['PST', 'CANC', 'ABD', 'AWD', 'WO'];
function settleMarket(code, h, a) {
  const t = h + a, W = (c) => (c ? 'won' : 'lost');
  switch (code) {
    case '1': return W(h > a); case 'X': return W(h === a); case '2': return W(h < a);
    case '1X': return W(h >= a); case 'X2': return W(h <= a); case '12': return W(h !== a);
    case 'DNB1': return h === a ? 'void' : W(h > a); case 'DNB2': return h === a ? 'void' : W(h < a);
    case 'O1.5': return W(t >= 2); case 'U1.5': return W(t <= 1); case 'O2.5': return W(t >= 3); case 'U2.5': return W(t <= 2);
    case 'O3.5': return W(t >= 4); case 'U3.5': return W(t <= 3); case 'GG': return W(h > 0 && a > 0); case 'NG': return W(h === 0 || a === 0);
    case 'H0.5': return W(h >= 1); case 'A0.5': return W(a >= 1); case 'H1.5': return W(h >= 2); case 'A1.5': return W(a >= 2);
    case '1&O1.5': return W(h > a && t >= 2); case '2&O1.5': return W(h < a && t >= 2);
    case '1X&U3.5': return W(h >= a && t <= 3); case 'X2&U3.5': return W(h <= a && t <= 3);
    default: return null;
  }
}
// score that counts for bets: the 90-minute result once extra time has started
const regScore = (f) => (f.ft && ['ET', 'BT', 'P', 'AET', 'PEN'].includes(f.status) ? f.ft : [f.hg, f.ag]);
const settledNow = (f) => DONE_ST.includes(f.status) || (f.ft && ['ET', 'BT', 'P'].includes(f.status));
function withLive(slip) {
  if (!slip || !S.scores) return slip;
  const byId = new Map(S.scores.fixtures.map((f) => [f.id, f]));
  const legs = slip.legs.map((l) => {
    const f = byId.get(l.fixtureId);
    if (!f || l.locked || ['won', 'lost', 'void'].includes(l.status)) return l;
    if (settledNow(f) && f.hg != null) { const [a, b] = regScore(f); return { ...l, status: settleMarket(l.code, a, b) || l.status, score: [a, b], minute: null }; }
    if (LIVE_ST.includes(f.status)) return { ...l, status: 'live', score: [f.hg ?? 0, f.ag ?? 0], minute: f.status === 'HT' ? 'HT' : f.elapsed ? f.elapsed + "'" : 'Live' };
    if (VOID_ST.includes(f.status)) return { ...l, status: 'void' };
    return l;
  });
  const st = legs.map((l) => l.status);
  const status = st.includes('lost') ? 'lost' : st.every((x) => x === 'won' || x === 'void') ? 'won' : st.some((x) => x === 'live' || x === 'won') ? 'live' : 'pending';
  return { ...slip, legs, status };
}
// ---------- My Bets: bets the visitor chose, tracked live on this device ----------
const MARKET_LIST = (home, away) => [
  ['1', `${home} to win`], ['X', 'Draw'], ['2', `${away} to win`],
  ['1X', `${home} or draw`], ['X2', `${away} or draw`], ['12', 'Either team to win (no draw)'],
  ['DNB1', `${home} (draw no bet)`], ['DNB2', `${away} (draw no bet)`],
  ['O1.5', 'Over 1.5 goals'], ['U1.5', 'Under 1.5 goals'], ['O2.5', 'Over 2.5 goals'], ['U2.5', 'Under 2.5 goals'],
  ['O3.5', 'Over 3.5 goals'], ['U3.5', 'Under 3.5 goals'], ['GG', 'Both teams to score'], ['NG', 'Not both teams to score'],
  ['H0.5', `${home} to score`], ['A0.5', `${away} to score`], ['H1.5', `${home} over 1.5 goals`], ['A1.5', `${away} over 1.5 goals`],
];
function readBets() { try { return JSON.parse(localStorage.getItem('pw_mybets') || '[]'); } catch (e) { return S.mybetsMem || []; } }
function saveBets(list) { S.mybetsMem = list; try { localStorage.setItem('pw_mybets', JSON.stringify(list)); } catch (e) {} updateBetCount(); }
function updateBetCount() {
  const n = readBets().filter((b) => !['won', 'lost', 'void'].includes(betState(b).status)).length;
  document.querySelectorAll('[data-betcount]').forEach((el) => { el.textContent = n ? String(n) : ''; el.hidden = !n; });
}
function addBet(game, m, silent) {
  const list = readBets();
  if (list.find((b) => b.fixtureId === game.fixtureId && b.code === m.code)) { if (!silent) toast('Already in My Bets'); return false; }
  list.push({ id: game.fixtureId + ':' + m.code, fixtureId: game.fixtureId, league: game.league, kickoff: game.kickoff, home: game.home, away: game.away, code: m.code, label: m.label, odds: m.odds ? +m.odds : null, addedAt: new Date().toISOString() });
  saveBets(list);
  if (!silent) toast('Added to My Bets — tracking live');
  return true;
}
function removeBet(id) { saveBets(readBets().filter((b) => b.id !== id)); }
// live state of one bet from the scores feed
function betState(b) {
  const f = (S.scores?.fixtures || []).find((x) => x.id === b.fixtureId);
  if (!f) return { status: new Date(b.kickoff) <= new Date() ? 'waiting' : 'pending' };
  if (settledNow(f) && f.hg != null) { const [x, y] = regScore(f); return { status: settleMarket(b.code, x, y) || 'pending', score: [x, y], minute: 'FT' }; }
  if (LIVE_ST.includes(f.status)) {
    // show whether the bet is winning right now, if the game ended at this score
    const now = settleMarket(b.code, f.hg ?? 0, f.ag ?? 0);
    return { status: 'live', score: [f.hg ?? 0, f.ag ?? 0], minute: f.status === 'HT' ? 'HT' : (f.elapsed || '') + "'", winningNow: now === 'won' };
  }
  if (VOID_ST.includes(f.status)) return { status: 'void', minute: f.status === 'PST' ? 'Postponed' : 'Off' };
  return { status: 'pending' };
}
// bet picker for any game
function openBetPicker(game, priced) {
  const dlg = document.getElementById('sheet');
  const odd = h('input', { class: 'input', type: 'number', inputmode: 'decimal', min: '1.01', step: '0.01', placeholder: 'e.g. 1.85' });
  const list = priced && priced.length ? priced : MARKET_LIST(game.home, game.away).map(([code, label]) => ({ code, label }));
  dlg.replaceChildren(h('div', { class: 'stack', style: 'gap:10px' },
    h('div', { class: 'row' }, h('h2', { id: 'sheetTitle' }, 'Add a bet'), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('cross'))),
    h('div', { class: 'small' }, `${game.home} v ${game.away} · ${game.league} · ${fmtDT(game.kickoff)}`),
    priced && priced.length ? null : h('label', { class: 'field' }, 'Your bookmaker odds (optional, used for total odds and returns)', odd),
    h('div', { class: 'picker' }, list.map((m) => h('button', { class: 'pick-row', onclick: () => { addBet(game, { ...m, odds: m.odds || (Number(odd.value) > 1 ? Number(odd.value) : null) }); dlg.close(); if ((location.hash || '').slice(1) === 'mybets') renderMyBets(); } },
      h('span', {}, m.label), h('span', { class: 'small' }, m.probability ? pct(m.probability) + ' · ' + odds(m.odds) : '+ Add'))))));
  dlg.showModal();
}

// ---------- My Bets page ----------
function renderMyBets() {
  const bets = readBets().sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  const states = bets.map(betState);
  const won = states.filter((x) => x.status === 'won').length, lost = states.filter((x) => x.status === 'lost').length;
  const live = states.filter((x) => x.status === 'live').length;
  const total = bets.reduce((p, b, i) => (b.odds && states[i].status !== 'void' ? p * b.odds : p), 1);
  const priced = bets.some((b) => b.odds);
  const status = !bets.length ? null : lost ? 'lost' : states.every((x) => x.status === 'won' || x.status === 'void') ? 'won' : 'open';
  const c = CUR[S.cur];
  const out = h('b', { class: 'ret-main' });
  const stake = h('input', { class: 'input', type: 'number', inputmode: 'decimal', min: '0', step: String(c.step), value: String(S.myStake ?? c.stake), 'aria-label': 'Stake',
    oninput: (e) => { S.myStake = e.target.value; out.textContent = money((Number(e.target.value) || 0) * total, S.cur); } });
  out.textContent = money((Number(stake.value) || 0) * total, S.cur);
  mount(h('div', { class: 'stack' },
    h('div', { class: 'row', style: 'align-items:flex-end' },
      h('div', {}, h('div', { class: 'eyebrow' }, h('span', { class: 'dot-live' }), live ? `${live} of your bets live now · auto-updating` : 'Auto-updates while games are on'), h('h1', {}, 'My Bets')),
      h('button', { class: 'btn ghost', style: 'width:auto;padding:0 16px;height:44px', onclick: async (e) => { e.target.disabled = true; await loadScores(); renderMyBets(); toast('Scores updated'); } }, 'Refresh')),
    bets.length ? freshness() : null,
    bets.length ? h('div', { class: 'slip' },
      status === 'won' ? h('div', { class: 'slip-banner won' }, icon('check'), `All ${bets.length} bets won`) : status === 'lost' ? h('div', { class: 'slip-banner lost' }, icon('cross'), `${lost} lost · ${won} won of ${bets.length}`) : h('div', { class: 'slip-banner live' }, h('span', { class: 'live-dot' }), `${won} won · ${lost} lost · ${bets.length - won - lost} to play`),
      h('div', { class: 'legs' }, bets.map((b, i) => myBetRow(b, states[i]))),
      priced ? h('div', { class: 'stakebox' }, h('label', { class: 'field', style: 'flex:0 0 130px' }, 'Stake (' + S.cur + ')', stake),
        h('div', { class: 'returns' }, h('span', { class: 'small' }, `Total odds ${odds(total)} · possible return`), out)) : null,
      h('div', { class: 'row', style: 'gap:8px' },
        h('button', { class: 'btn ghost', onclick: () => { saveBets(readBets().filter((b) => !['won', 'lost', 'void'].includes(betState(b).status))); renderMyBets(); } }, 'Clear finished'),
        h('button', { class: 'btn ghost', onclick: () => { saveBets([]); renderMyBets(); } }, 'Clear all')))
    : h('div', { class: 'panel stack', style: 'gap:10px' }, h('b', {}, 'No bets chosen yet'),
        h('p', { class: 'small', style: 'margin:0' }, 'Tap "+ Bet" on any game in Live, "Track this slip" on the free slip, or "+" next to any market or alternative. Your chosen bets then update here automatically with the live score and get ✓ or ✗ when the game ends.'),
        h('a', { class: 'btn', href: '#live', style: 'display:flex;align-items:center;justify-content:center' }, 'Choose games')),
    h('p', { class: 'note' }, 'Saved on this device only. Pitchwise doesn’t place bets — use your bookmaker. 18+, bet responsibly.')));
}
function myBetRow(b, st) {
  const s = st.status;
  const icls = s === 'waiting' ? 'pending' : s;
  const ic = h('span', { class: 'leg-ic ' + icls, role: 'img', 'aria-label': LEG_LABEL[icls] || s }); ic.innerHTML = LEG_ICON[icls] || LEG_ICON.pending;
  const right = s === 'live' ? h('span', { class: 'leg-score live' }, `${st.score[0]}–${st.score[1]}`, h('small', {}, ' ' + st.minute))
    : st.score ? h('span', { class: 'leg-score' }, `FT ${st.score[0]}–${st.score[1]}`) : h('span', { class: 'small', style: 'text-align:right' }, s === 'void' ? st.minute : fmtDT(b.kickoff));
  return h('div', { class: 'leg ' + icls },
    ic,
    h('span', { class: 'leg-main' }, h('span', { class: 'teamline' }, `${b.home} v ${b.away}`), h('span', { class: 'small' }, b.league), h('b', { style: 'font-size:14px' }, b.label),
      s === 'live' ? h('span', { class: 'small', style: `color:${st.winningNow ? 'var(--live)' : 'var(--lost)'};font-weight:600` }, st.winningNow ? 'Winning right now' : 'Not winning right now') : null,
      s === 'waiting' ? h('span', { class: 'small' }, 'Kicked off — score coming') : null),
    h('span', { class: 'leg-side' }, resultPill(s, st.minute || '', s === 'live' ? !!st.winningNow : null), b.odds ? h('span', { class: 'odds' }, odds(b.odds)) : null, right,
      h('button', { class: 'linkbtn', 'aria-label': 'Remove bet', onclick: () => { removeBet(b.id); renderMyBets(); } }, 'Remove')));
}

async function loadScores() { try { S.scores = await api('/api/scores'); } catch (e) { S.scores = S.scores || { fixtures: [] }; } }

// ---------- data ----------
async function loadFx() { try { S.fx = await api('/api/fx'); } catch (e) { S.fx = FX_DEFAULT; } }
async function loadPicks() { S.picks = await api('/api/picks'); S.user = S.picks.user; syncChrome(); }
async function loadResults() { S.results = await api('/api/results'); }
async function loadPlans() {
  S.plans = await api('/api/plans');
  const m = S.plans.methods;
  S.method = S.method || (m.mpesa ? 'mpesa' : m.card ? 'card' : m.demo ? 'demo' : null);
}

function syncChrome() {
  const pill = document.getElementById('premiumPill');
  pill.querySelector('span').textContent = S.user?.premium ? (S.user.tier ? S.user.tier[0].toUpperCase() + S.user.tier.slice(1) : 'Premium') : 'Go Premium';
  const note = document.getElementById('dataNote');
  if (S.picks) {
    const src = S.picks.source === 'demo' ? 'Demo data saved 8 Dec 2026' : 'Live data';
    note.textContent = `${src} · updated ${S.picks.updatedAt ? fmtDT(S.picks.updatedAt) : '—'} · times in your local time zone (${TZ_ABBR || TZ}, 24-hour clock). Odds shown are bookmaker odds where available, otherwise fair odds (100 ÷ win chance).`;
  }
}

// ---------- picks ----------
function crest(name, size = 48) {
  return h('div', { class: 'crest', style: `width:${size}px;height:${size}px;background:${teamColor(name)}` }, abbr(name));
}

function heroCard(p) {
  return h('button', { class: 'hero', onclick: () => openMatch(p), 'aria-label': `Pick of the Day: ${p.home} vs ${p.away}` },
    h('div', { class: 'row', style: 'position:relative;z-index:1' }, h('span', { class: 'badge' }, 'PICK OF THE DAY'), h('span', { class: 'small' }, `${p.league} · ${when(p.kickoff)}`)),
    h('div', { class: 'teams-big' },
      h('div', { class: 'team' }, crest(p.home), p.home), h('div', { class: 'vs' }, 'vs'), h('div', { class: 'team' }, crest(p.away), p.away)),
    h('div', { class: 'hero-foot' },
      h('div', {}, h('div', { class: 'small' }, 'Our prediction'), h('div', { style: 'font-weight:600;font-size:16px;margin-top:2px' }, p.tip)),
      h('div', { style: 'text-align:right' }, h('div', { class: 'small' }, 'Win chance ' + pct(p.probability)), h('div', { class: 'big-odds' }, '@ ' + odds(p.odds)))));
}

const LEG_ICON = {
  won: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  lost: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  void: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 12h12"/></svg>',
  pending: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  live: '<span class="live-dot" aria-hidden="true"></span>',
};
const LEG_LABEL = { won: 'Won', lost: 'Lost', void: 'Void (stake returned)', pending: 'Not started', live: 'Live' };
function legStatus(l) { return l.status === 'pending' && new Date(l.kickoff) <= new Date() ? 'live' : l.status; }

function whyBox(lines) {
  const d = h('details', { class: 'why', onclick: (e) => e.stopPropagation() }, h('summary', {}, 'Why this pick'),
    h('ul', {}, lines.map((t) => h('li', {}, t))));
  return d;
}
// PASSED / FAILED / LIVE label for a bet or a jackpot game
function resultPill(st, extra = '', up = null) {
  if (st === 'won') return h('span', { class: 'rpill won' }, '✓ PASSED');
  if (st === 'lost') return h('span', { class: 'rpill lost' }, '✗ FAILED');
  if (st === 'live') return h('span', { class: 'rpill live' + (up === true ? ' up' : up === false ? ' down' : '') }, h('span', { class: 'dot-live' }), 'LIVE' + (extra ? ' ' + extra : ''));
  return null;
}
function slipLeg(l) {
  const st = legStatus(l);
  const ic = h('span', { class: 'leg-ic ' + st, role: 'img', 'aria-label': LEG_LABEL[st] || st }); ic.innerHTML = LEG_ICON[st];
  const right = st === 'live'
    ? h('span', { class: 'leg-score live' }, l.score ? `${l.score[0]}–${l.score[1]}` : 'Live', l.minute ? h('small', {}, ' ' + l.minute) : null)
    : (st === 'won' || st === 'lost') && l.score ? h('span', { class: 'leg-score' }, `FT ${l.score[0]}–${l.score[1]}`)
    : null;
  if (l.locked) {
    return h('a', { class: 'leg locked', href: '#premium' }, h('span', { class: 'leg-ic' }, icon('lock')),
      h('span', { class: 'leg-main' }, h('span', { class: 'teamline' }, `${l.home} v ${l.away}`), h('span', { class: 'small' }, `${l.league} · ${fmtDT(l.kickoff)} · tip unlocks with Premium`)),
      h('span', { class: 'leg-side' }, right));
  }
  return h('div', { class: 'leg ' + st }, ic,
    h('span', { class: 'leg-main' }, h('span', { class: 'teamline' }, `${l.home} v ${l.away}`), h('span', { class: 'small' }, `${l.league} · ${fmtDT(l.kickoff)}`), h('span', { class: 'small' }, l.market || 'Match result'), h('b', { style: 'font-size:14px' }, l.tip),
      l.why && l.why.length ? whyBox(l.why) : null,
      h('button', { class: 'linkbtn more', onclick: () => openMatch(l) }, 'Match details & all markets ›'),
      l.alts && l.alts.length && st === 'pending' ? h('span', { class: 'alts' }, h('span', { class: 'alts-t' }, 'Alternatives:'), l.alts.map((a) => h('button', { class: 'alt', onclick: (e) => { e.stopPropagation(); addBet(l, a); } }, `+ ${a.label} @ ${odds(a.odds)} (${pct(a.probability)})`))) : null,
      l.probability ? h('span', { class: 'leg-chance' }, h('span', { class: 'bar' }, h('i', { style: `width:${l.probability}%` })), h('span', {}, pct(l.probability) + ' chance')) : null),
    h('span', { class: 'leg-side' }, resultPill(st, l.minute || ''), h('span', { class: 'odds' }, odds(l.odds)), l.bestBook ? h('span', { class: 'book' }, l.bestBook) : null, right));
}

function stakeBox(s) {
  const c = CUR[S.cur];
  const stake = S.stake ?? c.stake;
  const out = h('div', { class: 'returns' });
  const paint = (v) => {
    const st = Math.max(0, Number(v) || 0), ret = st * s.totalOdds;
    out.replaceChildren(
      h('div', {}, h('span', { class: 'small' }, 'Possible return'), h('b', { class: 'ret-main' }, money(ret, S.cur))),
      h('div', { class: 'ret-other small' }, Object.keys(CUR).filter((k) => k !== S.cur).map((k) => h('span', {}, money(conv(ret, S.cur, k), k)))));
  };
  const input = h('input', { class: 'input stake', type: 'number', inputmode: 'decimal', min: '0', step: String(c.step), value: String(stake), 'aria-label': 'Stake in ' + S.cur,
    oninput: (e) => { S.stake = e.target.value; paint(e.target.value); } });
  paint(stake);
  return h('div', { class: 'stakebox' },
    h('label', { class: 'field', style: 'flex:0 0 130px' }, 'Stake (' + S.cur + ')', input), out);
}

function slipCard(s, compact) {
  const won = s.legs.filter((l) => l.status === 'won').length;
  const live = s.legs.some((l) => legStatus(l) === 'live');
  const banner = s.status === 'won' ? h('div', { class: 'slip-banner won' }, icon('check'), `Slip won — all ${s.legs.length} correct at odds ${odds(s.totalOdds)}`)
    : s.status === 'lost' ? h('div', { class: 'slip-banner lost' }, icon('cross'), `Slip lost — ${won} of ${s.legs.length} correct`)
    : live ? h('div', { class: 'slip-banner live' }, h('span', { class: 'live-dot' }), `Live — ${won} of ${s.legs.length} won so far · updates automatically`)
    : null;
  const tierKind = ['gold', 'silver', 'bronze'].includes(s.kind) ? s.kind : null;
  const premium = !!tierKind || s.free === false || s.kind === 'value' || (s.kind === 'safe' && (s.date || '') >= '2026-12-17');
  const hidden = s.legs.some((l) => l.locked);
  const n = s.legs.length;
  const KIND = n >= 3
    ? { gold: `GOLD · ${n} GAMES`, silver: `SILVER · ${n} GAMES`, bronze: `BRONZE · ${n} GAMES`, banker: `FREE · SAFEST ${n} GAMES`, double: `FREE · ${n} GAMES`, safe: premium ? `PREMIUM · ${n} GAMES · ODDS 3–4` : `FREE · ${n} GAMES`, value: `PREMIUM · ${n} GAMES · BIG ODDS` }
    : { banker: 'FREE · BANKER OF THE DAY', double: 'FREE · SAFE DOUBLE', safe: premium ? 'PREMIUM · ODDS 3–4' : 'FREE SLIP', value: 'PREMIUM · BIG ODDS' };
  return h('section', { class: 'slip' + (compact ? ' compact' : '') + (premium ? ' premium' : '') + (tierKind ? ' tier-' + tierKind : '') + (s.kind === 'banker' ? ' banker' : ''), 'aria-label': KIND[s.kind] || 'Slip' },
    h('div', { class: 'row' },
      h('div', {}, h('span', { class: 'badge' + (tierKind ? ' tier ' + tierKind : premium ? ' gold' : '') }, n >= 3 ? (KIND[s.kind] || `SLIP · ${n} GAMES`) : `${KIND[s.kind] || 'SLIP'} · ${n} GAME${n > 1 ? 'S' : ''}`),
        !compact && s.chance ? h('div', { class: 'chance-big' }, h('b', {}, '≈ ' + Math.round(s.chance) + '%'), h('span', { class: 'small' }, n > 1 ? ` chance all ${n} win` : ' chance to win')) : null,
        compact ? h('div', { class: 'small', style: 'margin-top:6px' }, new Date(s.legs[0].kickoff).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ })) : null),
      h('div', { style: 'text-align:right' }, h('div', { class: 'small' }, 'Total odds'), h('div', { class: 'big-odds', style: 'font-size:28px' }, odds(s.totalOdds)))),
    banner,
    h('div', { class: 'legs' }, s.legs.map(slipLeg)),
    compact || hidden ? null : codesBlock(s.codes, s.codesNote),
    compact || hidden ? null : stakeBox(s),
    compact || hidden ? null : h('button', { class: 'btn ghost', onclick: () => { const n = s.legs.filter((l) => addBet(l, { code: l.code, label: l.tip, odds: l.odds }, true)).length; toast(n ? `Tracking ${n} game${n > 1 ? 's' : ''} in My Bets` : 'Already in My Bets'); } }, 'Track this slip in My Bets'),
    hidden && !compact ? h('a', { class: 'btn' + (tierKind ? ' btn-' + tierKind : ''), href: '#premium', onclick: () => { if (tierKind) { S.tier = tierKind; S.plan = tierKind + '-' + (S.period || 'month'); } }, style: 'display:flex;align-items:center;justify-content:center' },
      tierKind ? `Unlock with ${tierKind[0].toUpperCase() + tierKind.slice(1)}` + (S.user?.premium ? ' (upgrade)' : '') : s.kind === 'value' ? 'Unlock the big-odds slip' : 'Unlock the odds 3–4 slip') : null,
    compact || hidden ? null : h('p', { class: 'small', style: 'margin:0' }, tierKind
      ? `${tierKind[0].toUpperCase() + tierKind.slice(1)} slip: ${n} teams, each at odds 2.00+ and rated at least ${s.legs.reduce((m, l) => Math.min(m, Math.round(l.probability)), 100)}% likely — better than their prices suggest — after checking form, head-to-head and injuries. Big total odds (${odds(s.totalOdds)}) mean a smaller chance all ${n} win (about ${Math.round(s.chance)}%); stake accordingly.`
      : premium
      ? `Bigger odds, bigger risk: about a ${Math.round(s.chance)}% chance all ${n} win.`
      : s.kind === 'banker' && n === 1 ? `Our most likely result of the day across ${'23'} competitions — about ${Math.round(s.chance)}% likely, using bookmaker-market probabilities with the margin removed where available. Very likely is not certain: about ${Math.max(1, Math.round((100 - s.chance) / 10))} in 10 such picks still lose. ${s.legs.some((l) => l.bestBook) ? 'Best odds across major bookmakers.' : ''}`
      : ['banker', 'double'].includes(s.kind) && n >= 3 ? `${n} of the day's strongest picks, mostly straight wins (each at least ${s.legs.reduce((m, l) => Math.min(m, Math.round(l.probability)), 100)}% likely) — about ${Math.round(s.chance)}% chance all ${n} win. Every game is ticked ✓ or crossed ✗ here as soon as it ends.`
      : s.kind === 'double' ? `Two of the day's most likely results combined (each at least ${s.legs.reduce((m, l) => Math.min(m, Math.round(l.probability)), 100)}% likely) — about ${Math.round(s.chance)}% chance both win. Every game is ticked ✓ or crossed ✗ here as soon as it ends.`
      : `Total odds kept between 3 and 4, built from the steadiest markets with the highest combined chance (every leg at least ${s.legs.reduce((m, l) => Math.min(m, Math.round(l.probability)), 100)}% likely), using bookmaker-market probabilities with the margin removed where available. Even safe picks lose sometimes, and every game is ticked ✓ or crossed ✗ here as soon as it ends. ${s.legs.some((l) => l.bestBook) ? 'Best odds across 1xBet, Bet365, Pinnacle, Betway and others.' : 'Fair odds shown until bookmaker prices are on.'}`));
}

function pickCard(p) {
  const teams = h('div', { class: 'teams' },
    h('div', { class: 'teamline' }, h('span', { class: 'tdot', style: `background:${teamColor(p.home)}` }), p.home),
    h('div', { class: 'teamline' }, h('span', { class: 'tdot', style: `background:${teamColor(p.away)}` }), p.away));
  const meta = h('div', { class: 'meta' }, h('span', {}, p.league, p.free && !S.user?.premium ? h('span', { class: 'tag-free' }, 'FREE') : null), h('span', {}, when(p.kickoff)));
  if (p.locked) {
    return h('a', { class: 'card locked', href: '#premium' }, meta,
      h('div', { class: 'row', style: 'margin-top:10px' }, teams, h('span', { class: 'lockpill' }, icon('lock'), 'Premium')));
  }
  return h('button', { class: 'card', onclick: () => openMatch(p) }, meta,
    h('div', { class: 'row', style: 'margin-top:10px' }, teams,
      h('div', { style: 'text-align:right' }, h('div', { class: 'small' }, p.tip), h('span', { class: 'odds' }, odds(p.odds)))),
    h('div', { class: 'row', style: 'margin-top:12px;gap:10px' }, h('div', { class: 'bar' }, h('i', { style: `width:${p.probability}%` })), h('span', { class: 'conf' }, pct(p.probability))));
}

function promoPanel() {
  if (S.user?.premium) return h('div', { class: 'premium-ok' }, icon('crown'), h('div', {}, h('b', {}, 'Premium active'), h('div', { class: 'small' }, 'Until ' + new Date(S.user.premiumUntil).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' }))));
  return h('div', { class: 'panel stack', style: 'gap:12px' },
    h('span', { class: 'badge', style: 'align-self:flex-start' }, 'PREMIUM'),
    h('h2', {}, 'Unlock every pick, every day'),
    h('ul', { class: 'benefits' }, ['All daily predictions', 'Value alerts on bookmaker odds', 'Safer double-chance options', 'No ads'].map((t) => h('li', {}, icon('tick'), t))),
    h('a', { class: 'btn', href: '#premium', style: 'display:flex;align-items:center;justify-content:center' }, 'See plans from ' + money(S.cur === 'KES' ? 299 : conv(299, 'KES', S.cur), S.cur)));
}

// group any list of games by day, then by kick-off hour
function byDayHour(items, render) {
  const days = new Map();
  for (const it of items.slice().sort((a, b) => a.kickoff.localeCompare(b.kickoff))) {
    const dk = new Date(it.kickoff).toLocaleDateString('en-CA', { timeZone: TZ });
    if (!days.has(dk)) days.set(dk, new Map());
    const hk = fmtTime(it.kickoff).slice(0, 2) + ':00';
    const hours = days.get(dk); if (!hours.has(hk)) hours.set(hk, []); hours.get(hk).push(it);
  }
  return h('div', { class: 'stack', style: 'gap:14px' }, [...days.entries()].map(([dk, hours]) => h('section', { class: 'day' },
    h('h3', { class: 'day-h' }, fmtDay([...hours.values()][0][0].kickoff)),
    [...hours.entries()].map(([hk, games]) => h('div', { class: 'hour' }, h('div', { class: 'hour-h' }, hk + ' – ' + String((+hk.slice(0, 2) + 1) % 24).padStart(2, '0') + ':00', h('span', {}, `${games.length} game${games.length > 1 ? 's' : ''}`)),
      h('div', { class: 'grid' }, games.map(render)))))));
}

// ---------- live scores page ----------
function scoreRow(f) {
  const live = LIVE_ST.includes(f.status), done = DONE_ST.includes(f.status);
  const slip = S.picks?.slip?.legs.find((l) => l.fixtureId === f.id);
  const tip = S.picks?.picks?.find((p) => p.fixtureId === f.id && !p.locked);
  const leg = slip && withLive({ legs: [slip] }).legs[0];
  const badge = leg ? h('span', { class: 'sc-slip ' + leg.status }, leg.status === 'won' ? '✓ ' : leg.status === 'lost' ? '✗ ' : '', 'Free slip: ' + leg.tip) : tip ? h('span', { class: 'sc-slip' }, 'Tip: ' + tip.tip) : null;
  return h('div', { class: 'card sc' + (live ? ' is-live' : '') },
    h('div', { class: 'sc-time' }, live ? h('span', { class: 'sc-live' }, h('span', { class: 'live-dot' }), f.status === 'HT' ? 'HT' : (f.elapsed || '') + "'") : done ? h('span', {}, 'FT') : VOID_ST.includes(f.status) ? h('span', {}, f.status === 'PST' ? 'Postponed' : 'Off') : h('span', {}, fmtTime(f.kickoff))),
    h('div', { class: 'sc-teams' },
      h('div', { class: 'row' }, h('span', { class: 'teamline' }, f.home), h('b', { class: 'score' }, f.hg ?? (live || done ? 0 : ''))),
      h('div', { class: 'row' }, h('span', { class: 'teamline' }, f.away), h('b', { class: 'score' }, f.ag ?? (live || done ? 0 : ''))),
      h('div', { class: 'small' }, f.league), badge,
      !DONE_ST.includes(f.status) ? h('button', { class: 'addbet', onclick: () => {
        const g = { fixtureId: f.id, league: f.league, kickoff: f.kickoff, home: f.home, away: f.away };
        const known = S.picks?.slip?.legs.find((l) => l.fixtureId === f.id && l.markets) || S.picks?.picks?.find((p) => p.fixtureId === f.id && p.markets);
        openBetPicker(g, known ? known.markets : null);
      } }, '+ Bet') : null));
}
// how fresh the scores are, shown wherever live scores appear
function freshness() {
  const d = S.scores;
  if (!d || !d.updatedAt) return null;
  const t = fmtTime(d.updatedAt) + ' ' + TZ_ABBR;
  const mins = Math.round((Date.now() - new Date(d.updatedAt)) / 60e3);
  if (['budget', 'limit'].includes(d.live)) return h('div', { class: 'fresh paused' }, `Live updates paused — today's free data allowance is used up. Scores shown are as of ${t}; they resume after 3:00 am and finished games are then ticked.`);
  return h('div', { class: 'fresh' }, `Scores as of ${t}` + (mins > 1 ? ` (${mins} min ago)` : '') + (d.nextInMin != null ? ` · next update in about ${Math.max(1, d.nextInMin)} min` : ''));
}
function renderLive() {
  const d = S.scores;
  if (!d) return mount(h('div', { class: 'skeleton' }));
  const fx = d.fixtures || [];
  const liveN = fx.filter((f) => LIVE_ST.includes(f.status)).length;
  const btn = h('button', { class: 'btn ghost', style: 'width:auto;padding:0 16px;height:44px', onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Refreshing…'; await Promise.all([loadScores(), loadPicks()]); renderLive(); toast('Scores updated'); } }, 'Refresh');
  mount(h('div', { class: 'stack' },
    h('div', { class: 'row', style: 'align-items:flex-end' },
      h('div', {}, h('div', { class: 'eyebrow' }, h('span', { class: 'dot-live' }), liveN ? `${liveN} game${liveN > 1 ? 's' : ''} live now` : 'No games live right now'), h('h1', {}, 'Live scores')), btn),
    freshness(),
    h('p', { class: 'small', style: 'margin:0' }, 'On the free data plan scores update every few minutes during matches, not second by second, so a score can be a few minutes behind the game. This page checks for new scores every minute.'),
    fx.length ? byDayHour(fx, scoreRow) : h('div', { class: 'panel small' }, 'No games in our six leagues today. Check back on the next match day.')));
}

// ---------- Gold picks with booking codes (hand-picked set, Gold members only) ----------
function copyText(text, okMsg) {
  const fallback = () => {
    const ta = h('textarea', { readonly: true, style: 'position:fixed;opacity:0;top:0;left:0' }); ta.value = text; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) {} ta.remove();
    toast(ok ? okMsg : 'Could not copy — press and hold the code to copy it');
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => toast(okMsg), fallback); else fallback();
}
// Booking codes for a slip: an entry matches on date and kind, and every game it lists must be in the slip
function withCodes(slip, d) {
  if (!slip || slip.legs.some((l) => l.locked)) return slip;
  const ids = new Set(slip.legs.map((l) => String(l.fixtureId)));
  const hit = (d.slipCodes || []).find((e) => e.date === slip.date && (!e.kind || e.kind === slip.kind)
    && (!Array.isArray(e.fixtureIds) || (e.fixtureIds.length && e.fixtureIds.every((id) => ids.has(String(id))))));
  return hit ? { ...slip, codes: hit.codes || [], codesNote: hit.note } : slip;
}
function codesBlock(codes, note) {
  if (!codes || !codes.length) return null;
  return h('div', { class: 'stack', style: 'gap:8px' },
    h('h3', { class: 'gold-h' }, 'Booking codes'),
    h('div', { class: 'gold-codes' }, codes.map((c) => h('div', { class: 'gold-code' },
      h('div', {}, h('div', { class: 'small' }, c.site), h('code', { class: 'code-text' }, c.code),
        c.totalOdds ? h('div', { class: 'small' }, `Total odds ${odds(c.totalOdds)}`) : null,
        c.note ? h('div', { class: 'small' }, c.note) : null),
      h('button', { class: 'btn gold-copy', 'aria-label': `Copy ${c.site} code ${c.code}`, onclick: () => copyText(c.code, `${c.site} code ${c.code} copied`) }, 'Copy')))),
    note ? h('p', { class: 'small', style: 'margin:0' }, note) : null);
}
const TIER_ORDER = ['gold', 'silver', 'bronze'];
const TIER_RANK = { bronze: 1, silver: 2, gold: 3 };
const tierLabel = (t) => t[0].toUpperCase() + t.slice(1);
// kickoff in the viewer's time, plus Nairobi time when the viewer is elsewhere
function kickoffText(iso) {
  const base = when(iso);
  if (TZ === 'Africa/Nairobi' || new Date(iso) < new Date()) return base;
  const nbo = new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Nairobi' });
  return `${base} (${nbo} Nairobi)`;
}
const tipsLive = (g) => g && Array.isArray(g.picks) && g.picks.length && !(g.expires && new Date(g.expires) < new Date());
function tierTipsCard(t, g) {
  const n = g.picks.length, now = new Date();
  const started = g.picks.filter((p) => new Date(p.kickoff) <= now).length;
  return h('section', { class: `slip premium tier-${t} gold-tips`, 'aria-label': `${tierLabel(t)} picks with booking codes` },
    h('div', { class: 'row' },
      h('div', {}, h('span', { class: 'badge tier ' + t }, `${t.toUpperCase()} · ${n} PICKS · BOOKING CODES`),
        h('h2', { style: 'margin:8px 0 0' }, g.title || `${tierLabel(t)} picks`),
        h('div', { class: 'small' }, [g.date ? fmtDay(g.date + 'T12:00:00+03:00') : null, g.updated ? `updated ${fmtDT(g.updated)}` : null].filter(Boolean).join(' · ')))),
    h('div', { class: 'gold-picks' }, g.picks.map((p, i) => {
      const on = new Date(p.kickoff) <= now;
      return h('div', { class: 'gold-pick' + (on ? ' started' : '') },
        h('span', { class: 'gold-n n-' + t }, String(i + 1)),
        h('div', { class: 'gold-main' },
          h('b', {}, p.tip),
          h('div', { class: 'small' }, `${p.home} v ${p.away}`, p.league ? ` · ${p.league}` : ''),
          h('div', { class: 'small' }, on ? 'Started — this pick can no longer be added' : kickoffText(p.kickoff))),
        p.odds ? h('div', { class: 'gold-odds' }, odds(p.odds)) : null);
    })),
    started && started < n ? h('p', { class: 'small', style: 'margin:0' }, `${started} of ${n} games have started, so a code may now load only the games still to play.`) : null,
    started === n ? h('p', { class: 'small', style: 'margin:0' }, 'All these games have started. The next set is posted each morning, Nairobi time.') : null,
    g.oddsNote ? h('p', { class: 'small', style: 'margin:0' }, g.oddsNote) : null,
    started < n && (g.codes || []).length ? h('h3', { class: 'gold-h' }, 'Booking codes') : null,
    started < n ? h('div', { class: 'gold-codes' }, (g.codes || []).map((c) => h('div', { class: 'gold-code code-' + t },
      h('div', {}, h('div', { class: 'small' }, c.site), h('code', { class: 'code-text' }, c.code),
        c.totalOdds ? h('div', { class: 'small' }, `Total odds ${odds(c.totalOdds)}`) : null,
        c.note ? h('div', { class: 'small' }, c.note) : null),
      h('button', { class: 'btn btn-' + t + ' gold-copy', 'aria-label': `Copy ${c.site} code ${c.code}`, onclick: () => copyText(c.code, `${c.site} code ${c.code} copied`) }, 'Copy')))) : null,
    ...(g.notes || []).map((x) => h('p', { class: 'small', style: 'margin:0' }, x)),
    h('p', { class: 'small', style: 'margin:0' }, g.footer || 'Codes load the picks into a betslip on that site; check every price there before you stake. Higher odds mean a lower chance of winning. 18+ only, and never stake more than you can afford to lose.'));
}
function tierTipsCards(d) {
  const tips = d.tierTips || (d.goldTips ? { gold: d.goldTips } : {});
  const my = S.user?.premium ? TIER_RANK[S.user.tier || 'gold'] || 0 : 0;
  const out = [], locked = [];
  for (const t of TIER_ORDER) {
    if (TIER_RANK[t] > my) { locked.push(t); continue; }
    const g = tips[t];
    if (tipsLive(g)) out.push(tierTipsCard(t, g));
    else if (TIER_RANK[t] === my) out.push(h('div', { class: `panel gold-tips-promo tier-${t}` },
      h('div', {}, h('span', { class: 'badge tier ' + t }, t.toUpperCase()),
        h('b', { style: 'display:block;margin-top:8px' }, `The next ${tierLabel(t)} picks are on the way`),
        h('div', { class: 'small' }, 'A new set with booking codes is posted every morning, Nairobi time. Please check back soon.'))));
  }
  if (locked.length) out.push(h('div', { class: 'panel gold-tips-promo' },
    h('div', {}, h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, locked.map((t) => h('a', { class: 'badge tier ' + t, href: '#premium', onclick: () => { S.tier = t; S.plan = t + '-' + (S.period || 'month'); } }, t.toUpperCase()))),
      h('b', { style: 'display:block;margin-top:8px' }, `${locked.map(tierLabel).join(', ')} picks with booking codes`),
      h('div', { class: 'small' }, 'A fresh hand-picked set every day, with ready-made codes for Betika, SportyBet and SportPesa. Gold has the best chance per pick; Bronze pays the most and comes in least often.')),
    h('a', { class: 'gold-lock', href: '#premium', 'aria-label': 'See Premium plans', onclick: () => { S.tier = locked[0]; S.plan = locked[0] + '-' + (S.period || 'month'); } }, icon('lock'))));
  return out;
}

function renderPicks() {
  const d = S.picks;
  if (!d) return mount(h('div', { class: 'stack' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })));
  const list = d.picks.filter((p) => S.league === 'All' || p.league === S.league);
  const chips = h('div', { class: 'chips', role: 'tablist', 'aria-label': 'Leagues' },
    ['All', ...new Set((d.picks || []).map((p) => p.league))].map((l) => h('button', { class: 'chip', role: 'tab', 'aria-selected': String(l === S.league), onclick: () => { S.league = l; renderPicks(); } }, l)));
  const lockedCount = d.picks.filter((p) => p.locked).length;
  const main = h('div', { class: 'stack' },
    h('div', {}, h('div', { class: 'eyebrow' }, h('span', { class: 'dot-live' }), d.source === 'demo' ? 'Real fixtures · saved snapshot' : d.updatedAt && Date.now() - new Date(d.updatedAt) > 6 * 36e5 ? `Games list last updated ${fmtDT(d.updatedAt)}` : 'Live fixtures · updated automatically'),
      h('h1', {}, 'Free picks every day')),
    ...tierTipsCards(d),
    h('a', { class: 'panel jp-promo', href: '#jackpot' }, h('div', {}, h('b', {}, 'SportPesa Jackpot predictions'), h('div', { class: 'small' }, 'All jackpot games analysed — single picks or with doubles')), h('span', { 'aria-hidden': 'true' }, '›')),
    ...[...new Set([...(d.freeSlips || []), ...(d.premiumSlips || [])].map((x) => x.date))].sort().map((day) => h('div', { class: 'stack', style: 'gap:10px' },
      h('h2', { class: 'slip-day' }, dayTitle(day)),
      ...(d.freeSlips || []).filter((x) => x.date === day).map((x) => slipCard(withLive(withCodes(x, d)))),
      ...(d.premiumSlips || []).filter((x) => x.date === day).map((x) => slipCard(withLive(withCodes({ ...x, free: false }, d)))))),
    d.error && !d.picks.length ? h('div', { class: 'panel' }, 'Fixtures are refreshing — please check back in a few minutes.') : null,
    d.pickOfTheDay ? heroCard(d.pickOfTheDay) : null,
    list.length ? h('h2', {}, 'More predictions') : null,
    list.length ? chips : null,
    list.length ? byDayHour(list, pickCard) : d.picks.length ? h('div', { class: 'panel small' }, 'No more predictions for this league in the next few days.') : null,
    lockedCount && !S.user?.premium ? h('a', { class: 'btn ghost', href: '#premium', style: 'display:flex;align-items:center;justify-content:center' }, `Unlock ${lockedCount} more predictions with Premium`) : null);
  mount(h('div', { class: 'layout' }, main, h('aside', { class: 'stack' }, promoPanel())));
}

function booksPanel(p) {
  const rows = Object.entries(p.books).sort((a, b) => b[1] - a[1]);
  const c = CUR[S.cur];
  return h('section', { class: 'panel' }, h('h2', {}, 'Compare bookmakers'),
    h('p', { class: 'small', style: 'margin:4px 0 8px' }, `${p.tip} · return on ${money(c.stake, S.cur)}`),
    rows.map(([name, o], i) => h('div', { class: 'mk-row' + (i === 0 ? ' on' : ''), style: 'grid-template-columns:minmax(0,1fr) 54px 90px' },
      h('span', { class: 'mk-label' }, name, i === 0 ? h('span', { class: 'tag-free', style: 'color:var(--accent-text);border-color:var(--accent-line)' }, 'BEST') : null),
      h('span', { class: 'mk-odds' }, odds(o)),
      h('span', { class: 'mk-pct' }, money(c.stake * o, S.cur)))));
}

function marketsPanel(p) {
  const groups = [...new Set(p.markets.map((m) => m.group))];
  return h('section', { class: 'panel' }, h('h2', {}, 'All markets'),
    h('p', { class: 'small', style: 'margin:4px 0 8px' }, 'Tap any market to add it to My Bets. Chance from our score model · odds are the best price across major bookmakers where available, otherwise fair odds.'),
    groups.map((g) => h('div', { class: 'mk-group' }, h('div', { class: 'mk-title' }, g),
      p.markets.filter((m) => m.group === g).map((m) => h('div', { class: 'mk-row' + (m.code === p.code ? ' on' : '') },
        h('button', { class: 'mk-label linkbtn', style: 'text-align:left', onclick: () => addBet(p, m) }, '+ ' + m.label, m.code === p.code ? h('span', { class: 'tag-free', style: 'color:var(--accent-text);border-color:var(--accent-line)' }, 'PICK') : null),
        h('span', { class: 'mk-bar' }, h('i', { style: `width:${m.probability}%` })),
        h('span', { class: 'mk-pct' }, pct(m.probability)),
        h('span', { class: 'mk-odds' }, odds(m.odds), m.bestBook ? h('small', {}, m.bestBook) : null))))));
}

function openMatch(p) {
  const dlg = document.getElementById('sheet');
  const pr = p.probs;
  dlg.replaceChildren(
    h('div', { class: 'row' }, h('span', { class: 'small' }, `${p.league} · ${fmtDT(p.kickoff)}`), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('cross'))),
    h('div', { class: 'teams-big', style: 'margin-bottom:8px' }, h('div', { class: 'team' }, crest(p.home, 56), p.home), h('div', { class: 'vs' }, 'vs'), h('div', { class: 'team' }, crest(p.away, 56), p.away)),
    h('div', { class: 'stack', style: 'gap:12px' },
      h('section', { class: 'panel' }, h('h2', { id: 'sheetTitle' }, 'Win probability'),
        h('div', { class: 'split' }, h('div', { style: `width:${pr.home}%;background:var(--accent)` }), h('div', { style: `width:${pr.draw}%;background:var(--grey)` }), h('div', { style: `width:${pr.away}%;background:var(--blue)` })),
        h('div', { class: 'three' }, h('div', {}, 'Home', h('b', {}, pct(pr.home))), h('div', { style: 'text-align:center' }, 'Draw', h('b', {}, pct(pr.draw))), h('div', { style: 'text-align:right' }, 'Away', h('b', {}, pct(pr.away))))),
      h('section', { class: 'panel', style: 'border-color:var(--accent-line)' },
        h('div', { class: 'small', style: 'color:var(--accent-text);font-weight:700;letter-spacing:1px' }, 'OUR PICK' + (p.market ? ' · ' + p.market.toUpperCase() : '')),
        h('div', { class: 'row', style: 'margin-top:6px' },
          h('div', {}, h('div', { style: 'font-size:18px;font-weight:600' }, p.tip),
            h('div', { class: 'small' }, `Chance ${pct(p.probability)} · fair odds ${odds(p.fairOdds)}`, p.bookOdds ? ` · bookmaker ${odds(p.bookOdds)}` : '')),
          h('div', { class: 'big-odds', style: 'font-size:26px' }, odds(p.odds))),
        p.value != null ? h('div', { class: 'small', style: 'margin-top:6px' }, p.value > 0 ? `Value edge +${Math.round(p.value * 100)}% vs bookmaker` : 'Bookmaker price is below our fair odds — consider the safer option') : null),
      p.xg ? h('p', { class: 'small', style: 'margin:0' }, `Expected goals: ${p.home} ${p.xg.home.toFixed(1)} – ${p.xg.away.toFixed(1)} ${p.away}`) : null,
      p.why && p.why.length ? h('section', { class: 'panel' }, h('h2', {}, 'Our analysis'), h('ul', { class: 'why-list' }, p.why.map((t) => h('li', {}, t)))) : null,
      p.alts && p.alts.length ? h('section', { class: 'panel' }, h('h2', {}, 'Alternative bets'),
        p.alts.map((a) => h('div', { class: 'mk-row', style: 'grid-template-columns:96px minmax(0,1fr) 42px 44px' },
          h('span', { class: 'small', style: 'font-weight:700;color:var(--accent-text)' }, a.kind), h('button', { class: 'mk-label linkbtn', style: 'text-align:left', onclick: () => addBet(p, a) }, '+ ' + a.label), h('span', { class: 'mk-pct' }, pct(a.probability)), h('span', { class: 'mk-odds' }, odds(a.odds))))) : null,
      p.books ? booksPanel(p) : null,
      p.markets ? marketsPanel(p) : null,
      p.doubleChance ? h('section', { class: 'panel row' },
        h('div', {}, h('div', { style: 'font-weight:500' }, 'Safer: ' + p.doubleChance.tip), h('div', { class: 'small' }, 'Chance ' + pct(p.doubleChance.probability))),
        h('span', { class: 'score', style: 'background:var(--line);border-radius:8px;padding:5px 10px' }, odds(p.doubleChance.fairOdds))) : null,
      h('p', { class: 'note' }, '18+ · Compare with your bookmaker before betting. Predictions are not guarantees.')));
  dlg.showModal();
}

// ---------- results ----------
// ---------- calendar of past picks ----------
const dayKey = (dt) => dt.toLocaleDateString('en-CA', { timeZone: TZ });
function dayTitle(day) {
  const t = dayKey(new Date()), tm = dayKey(new Date(Date.now() + 864e5)), y = dayKey(new Date(Date.now() - 864e5));
  const label = new Date(day + 'T12:00:00Z').toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  return (day === t ? 'Today · ' : day === tm ? 'Tomorrow · ' : day === y ? 'Yesterday · ' : '') + label;
}
function slipState(x) {
  const st = x.legs.map((l) => l.status);
  if (st.includes('lost')) return 'lost';
  if (st.length && st.every((v) => v === 'won' || v === 'void')) return 'won';
  return x.legs.some((l) => new Date(l.kickoff) <= new Date()) ? 'live' : 'pending';
}
// a day is ✓ when all its free picks won, ✗ when all lost, ◐ when some won
function dayStatus(entry) {
  if (!entry) return null;
  const free = ['banker', 'double', 'safe'].map((k) => entry[k]).filter((x) => x && (x.free === true || (x.free === undefined && x.kind === 'safe')));
  if (!free.length) return null;
  const st = free.map(slipState);
  if (st.some((v) => v === 'live' || v === 'pending')) return st.includes('live') ? 'live' : 'pending';
  return st.every((v) => v === 'won') ? 'won' : st.every((v) => v === 'lost') ? 'lost' : 'mixed';
}
function calendar(days) {
  const sel = S.calDay || dayKey(new Date());
  const [yy, mm] = (S.calMonth || sel.slice(0, 7)).split('-').map(Number);
  const first = new Date(Date.UTC(yy, mm - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday first
  const count = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  const today = dayKey(new Date());
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(h('span', { class: 'cal-c empty' }));
  for (let d = 1; d <= count; d++) {
    const key = `${yy}-${String(mm).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const st = dayStatus(days[key]);
    cells.push(h('button', { class: `cal-c ${st || 'none'}${key === sel ? ' sel' : ''}${key === today ? ' today' : ''}`, 'aria-label': `${d}${st === 'won' ? ' ✓' : st === 'lost' ? ' ✗' : ''} — ${new Date(key + 'T12:00:00Z').toLocaleDateString([], { day: 'numeric', month: 'long', timeZone: 'UTC' })}: ${({ won: 'all free picks won', lost: 'lost', mixed: 'some won', live: 'in play', pending: 'upcoming' })[st] || 'no slip'}`, 'aria-pressed': String(key === sel), disabled: !days[key],
      onclick: () => { S.calDay = key; renderResults(); } }, h('span', { class: 'cal-n' }, String(d)), h('span', { class: 'cal-i' }, st === 'won' ? '✓' : st === 'lost' ? '✗' : st === 'mixed' ? '◐' : st === 'live' ? '●' : st === 'pending' ? '○' : '')));
  }
  const shift = (n) => { const dt = new Date(Date.UTC(yy, mm - 1 + n, 1)); S.calMonth = dt.toISOString().slice(0, 7); renderResults(); };
  const keys = Object.keys(days).filter((k) => k.startsWith(`${yy}-${String(mm).padStart(2, '0')}`));
  const won = keys.filter((k) => dayStatus(days[k]) === 'won').length, lost = keys.filter((k) => dayStatus(days[k]) === 'lost').length;
  return h('section', { class: 'panel cal' },
    h('div', { class: 'row' }, h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => shift(-1) }, '‹'),
      h('div', { style: 'text-align:center' }, h('b', {}, first.toLocaleDateString([], { month: 'long', year: 'numeric', timeZone: 'UTC' })), h('div', { class: 'small' }, `Free slips: ${won} won · ${lost} lost`)),
      h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: () => shift(1) }, '›')),
    h('div', { class: 'cal-g' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => h('span', { class: 'cal-w' }, w)), cells),
    h('div', { class: 'cal-key small' }, h('span', {}, '✓ all free picks won'), h('span', {}, '◐ some won'), h('span', {}, '✗ lost'), h('span', {}, '● in play'), h('span', {}, '○ upcoming')));
}

function renderResults() {
  const d = S.results;
  if (!d) return mount(h('div', { class: 'skeleton' }));
  const r = d.record;
  const leagues = [...new Set(d.recent.map((x) => x.league))];
  if (!S.resultsLeague || !leagues.includes(S.resultsLeague)) S.resultsLeague = leagues[0];
  const settled = d.settled.length
    ? h('div', { class: 'grid' }, d.settled.map((p) => h('div', { class: 'card res' },
        h('div', { class: 'res-badge' + (p.result === 'lost' ? ' lost' : ''), 'aria-label': p.result }, icon(p.result === 'won' ? 'check' : 'cross')),
        h('div', { style: 'flex:1;min-width:0' }, h('div', { class: 'teamline' }, `${p.home} ${p.home_goals}–${p.away_goals} ${p.away}`), h('div', { class: 'small' }, p.tip)),
        h('div', { style: 'text-align:right' }, h('div', { class: 'score' }, odds(p.odds)), h('div', { class: 'small', style: `color:${p.result === 'won' ? 'var(--win-text)' : 'var(--lost)'};font-weight:600` }, p.result === 'won' ? 'Won' : 'Lost')))))
    : h('div', { class: 'panel' }, h('b', {}, 'Our track record starts with the current picks.'), h('div', { class: 'small' }, 'Every published pick is settled automatically after full time and shown here — wins and losses.'));
  mount(h('div', { class: 'stack' },
    h('div', {}, h('div', { class: 'eyebrow' }, 'Fully transparent · every pick logged'), h('h1', {}, 'Results')),
    d.days ? calendar(d.days) : null,
    d.days && d.days[S.calDay || dayKey(new Date())] ? h('div', { class: 'stack', style: 'gap:10px' },
      h('h2', { class: 'slip-day' }, dayTitle(S.calDay || dayKey(new Date()))),
      ...['banker', 'double', 'gold', 'silver', 'bronze', 'safe', 'value'].map((k) => d.days[S.calDay || dayKey(new Date())][k]).filter(Boolean).map((x) => slipCard(withLive(x))))
      : d.days ? h('p', { class: 'small', style: 'margin:0' }, 'No slip on this day. Choose a marked day in the calendar.') : null,
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Free safest slips won'), h('b', {}, r.bankers ? `${r.bankersWon} of ${r.bankers}` : '—')),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Free slips won'), h('b', {}, r.doubles ? `${r.doublesWon} of ${r.doubles}` : '—')),
      ...['gold', 'silver', 'bronze'].map((t) => h('div', { class: 'stat tierstat ' + t }, h('span', { class: 'small' }, `${t[0].toUpperCase() + t.slice(1)} slips won`), h('b', {}, r.tiers?.[t]?.slips ? `${r.tiers[t].won} of ${r.tiers[t].slips}` : 'starts today'))),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Hit rate'), h('b', {}, r.hitRate == null ? '—' : r.hitRate + '%')),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Picks settled'), h('b', {}, r.picks)),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Won'), h('b', {}, r.won)),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Profit (1 unit/pick)'), h('b', { style: `color:${r.profitUnits >= 0 ? 'var(--win-text)' : 'var(--lost)'}` }, (r.profitUnits > 0 ? '+' : '') + r.profitUnits))),
    (d.slips || []).length ? h('h2', {}, 'Past slips') : null,
    (d.slips || []).length ? h('div', { class: 'grid' }, d.slips.map((s) => slipCard(s, true))) : null,
    h('h2', {}, 'Settled picks'), settled,
    statsPanel(),
    leagues.length ? h('h2', {}, 'Latest full-time scores') : null,
    leagues.length ? h('div', { class: 'chips', role: 'tablist' }, leagues.map((l) => h('button', { class: 'chip', role: 'tab', 'aria-selected': String(l === S.resultsLeague), onclick: () => { S.resultsLeague = l; renderResults(); } }, l))) : null,
    h('div', { class: 'grid' }, d.recent.filter((x) => x.league === S.resultsLeague).map((x) => h('div', { class: 'card' },
      h('div', { class: 'meta' }, h('span', {}, x.league), h('span', {}, 'FT · ' + new Date(x.date).toLocaleDateString([], { day: 'numeric', month: 'short' }))),
      h('div', { class: 'row', style: 'margin-top:8px' }, h('span', { class: 'teamline' }, x.home), h('span', { class: 'score' }, x.hg)),
      h('div', { class: 'row', style: 'margin-top:4px' }, h('span', { class: 'teamline' }, x.away), h('span', { class: 'score' }, x.ag)))))));
}

// ---------- premium ----------
function renderPremium() {
  if (!S.plans) return mount(h('div', { class: 'skeleton' }));
  const ready = !!S.plans.methods.paystack;
  const tiers = S.plans.tiers || [];
  const rec = S.results?.record?.tiers || {};
  if (!tiers.find((t) => t.id === S.tier)) S.tier = 'gold';
  const plansOf = (t) => S.plans.plans.filter((p) => p.tier === t);
  const plan = S.plans.plans.find((p) => p.tier === S.tier && p.period === S.period) || plansOf(S.tier)[1] || S.plans.plans[0];
  S.plan = plan.id;
  const price = (kes) => money(S.cur === 'KES' ? kes : conv(kes, 'KES', S.cur), S.cur);
  const err = h('p', { class: 'err', role: 'alert' });
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', placeholder: 'you@example.com', value: S.user?.email || '' });
  const payBtn = h('button', { class: 'btn btn-' + plan.tier }, ready ? `Pay ${money(plan.kes, 'KES')} for ${plan.name} — M-Pesa or card` : 'Payments open soon');
  if (!ready) payBtn.disabled = true;
  payBtn.addEventListener('click', () => pay({ email: email.value, err, btn: payBtn }));
  const myTier = S.user?.premium ? (S.user.tier || 'gold') : null;
  const tname = (t) => t[0].toUpperCase() + t.slice(1);
  const head = myTier
    ? [h('h1', {}, `You are ${tname(myTier)}`), h('div', { class: 'premium-ok tier-' + myTier }, icon('crown'), h('div', {}, h('b', {}, `${tname(myTier)} slips${myTier !== 'bronze' ? ' and all lower tiers' : ''} unlocked`), h('div', { class: 'small' }, `${S.user.email} · active until ${new Date(S.user.premiumUntil).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}`))),
       h('a', { class: 'btn', href: '#picks', style: 'display:flex;align-items:center;justify-content:center' }, "See today's slips"), h('p', { class: 'small', style: 'margin:0' }, 'Buying again adds time to that tier. Upgrade any time to open the higher tiers.')]
    : [h('div', {}, h('span', { class: 'badge' }, 'PITCHWISE PREMIUM'), h('h1', { style: 'margin-top:12px' }, 'Choose your level: Gold, Silver or Bronze')),
       h('p', { class: 'small', style: 'margin:0' }, 'Every Premium slip has strictly 3 or 4 team picks, each at odds of 2.00 or more. We only pick a team when our combined estimate (bookmakers, our ratings model and the data provider) rates it at least as likely as its price suggests, and after checking form, head-to-head records and injuries. Gold has the highest chance per pick; Bronze the biggest payouts. Each tier includes every lower tier.')];
  mount(h('div', { class: 'stack', style: 'max-width:620px' }, ...head,
    h('div', { class: 'tiers', role: 'radiogroup', 'aria-label': 'Choose a tier' }, tiers.map((t) => {
      const from = plansOf(t.id)[0];
      const r = rec[t.id];
      return h('button', { class: 'tiercard ' + t.id, role: 'radio', 'aria-checked': String(t.id === S.tier), onclick: () => { S.tier = t.id; renderPremium(); } },
        h('span', { class: 'tier-medal', 'aria-hidden': 'true' }, t.id === 'gold' ? '🥇' : t.id === 'silver' ? '🥈' : '🥉'),
        h('span', { style: 'flex:1;min-width:0;text-align:left' }, h('b', { style: 'display:block;font-size:17px' }, t.name + (t.id === 'gold' ? ' · highest chance' : t.id === 'bronze' ? ' · biggest odds' : '')), h('span', { class: 'small' }, t.about),
          h('span', { class: 'small', style: 'display:block;margin-top:4px;font-weight:600' }, r && r.slips ? `Record: ${r.won} of ${r.slips} slips won` : 'Record: tracked from today')),
        h('span', { style: 'text-align:right' }, h('span', { class: 'small' }, 'from'), h('span', { class: 'price', style: 'display:block' }, price(from.kes)), h('span', { class: 'small' }, '/ week')));
    })),
    h('div', { class: 'plans', role: 'radiogroup', 'aria-label': 'Choose how long' }, plansOf(S.tier).map((p) =>
      h('button', { class: 'plan', role: 'radio', 'aria-checked': String(p.id === plan.id), onclick: () => { S.period = p.period; renderPremium(); } },
        h('span', { class: 'radio' }),
        h('span', { style: 'flex:1' }, h('b', { style: 'display:block' }, p.name), h('span', { class: 'small' }, `${p.days} days` + (p.period === 'year' ? ' · best value' : ''))),
        h('span', {}, h('span', { class: 'price', style: 'display:block' }, price(p.kes)), h('span', { class: 'small' }, Object.keys(CUR).filter((k) => k !== S.cur).map((k) => '≈ ' + money(conv(p.kes, 'KES', k), k)).join(' · ')))))),
    h('label', { class: 'field' }, 'Email (your Premium is linked to it)', email),
    h('div', { class: 'paylogos' }, h('span', {}, 'M-Pesa'), h('span', {}, 'Visa'), h('span', {}, 'Mastercard'), h('span', {}, 'Airtel Money')),
    payBtn, err,
    h('p', { class: 'small', style: 'margin:0' }, 'Secure checkout by Paystack. Charged in Kenyan shillings; cards from other countries are converted by your bank. Other currencies shown are estimates.'),
    h('button', { class: 'btn ghost', type: 'button', onclick: () => openAccount() }, 'Already paid? Restore Premium'),
    h('p', { class: 'note' }, 'One-off payment for the period chosen — no automatic renewal. 18+ only. Our tiers reflect how likely slips are to win; no prediction is guaranteed and all past results are shown openly on the Results page.')));
}

async function pay({ email, err, btn }) {
  err.textContent = '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) { err.textContent = 'Enter a valid email address.'; return; }
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Opening secure checkout…';
  try {
    const r = await api('/api/pay', { method: 'POST', body: { plan: S.plan, email: String(email).trim() } });
    if (r.redirect) { location.href = r.redirect; return; }
  } catch (e) { err.textContent = e.message; }
  btn.disabled = false; btn.textContent = label;
}

async function waitForPayment(ref) {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const s = await api('/api/pay/status/' + encodeURIComponent(ref)).catch(() => null);
    if (s?.payment.status === 'paid') return afterPaid();
    if (s?.payment.status === 'failed') { toast('Payment was not completed. Please try again.'); return; }
  }
  toast('Still waiting — Premium unlocks automatically once payment is confirmed.');
}

async function afterPaid() {
  toast('Payment received — Premium is active!');
  await loadPicks();
  location.hash = '#picks';
  route();
}

// ---------- account ----------
function openAccount() {
  const dlg = document.getElementById('sheet');
  const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('cross'));
  if (S.user?.premium) {
    dlg.replaceChildren(h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('h2', { id: 'sheetTitle' }, 'Your Premium'), close),
      h('div', { class: 'premium-ok tier-' + (S.user.tier || 'gold') }, icon('crown'), h('div', {}, h('b', {}, S.user.email), h('div', { class: 'small' }, `${(S.user.tier || 'gold').toUpperCase()} member · active until ` + fmtDT(S.user.premiumUntil)))),
      h('button', { class: 'btn ghost', onclick: async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); dlg.close(); S.user = null; S.picks = null; await loadPicks(); route(); } }, 'Sign out on this device')));
    return dlg.showModal();
  }
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', required: true });
  const ref = h('input', { class: 'input', type: 'text', required: true, placeholder: 'e.g. pw_3f9a1c…' });
  const err = h('p', { class: 'err', role: 'alert' });
  const submit = h('button', { class: 'btn', type: 'submit' }, 'Restore Premium');
  dlg.replaceChildren(h('form', { class: 'stack', style: 'gap:12px', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; submit.disabled = true;
    try {
      const r = await api('/api/restore', { method: 'POST', body: { email: email.value.trim(), reference: ref.value.trim() } });
      S.user = r.user; dlg.close(); toast('Premium restored on this device'); S.picks = null; await loadPicks(); location.hash = '#picks'; route();
    } catch (ex) { err.textContent = ex.message; }
    submit.disabled = false;
  } },
    h('div', { class: 'row' }, h('h2', { id: 'sheetTitle' }, 'Restore Premium'), close),
    h('p', { class: 'small', style: 'margin:0' }, 'On a new phone or browser? Enter the email you paid with and the payment reference from your Paystack receipt email.'),
    h('label', { class: 'field' }, 'Email', email), h('label', { class: 'field' }, 'Payment reference', ref),
    err, submit, h('a', { class: 'btn ghost', href: '#premium', onclick: () => dlg.close(), style: 'display:flex;align-items:center;justify-content:center' }, 'See Premium plans')));
  dlg.showModal();
}

// ---------- router ----------
// ---------- Jackpot predictions (SportPesa Mega / Midweek Jackpot) ----------
async function loadJackpot() { S.jackpot = await api('/api/jackpot').catch(() => ({ jackpots: [] })); }
const jpKey = (g) => [g.home, g.away].map((t) => String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()).join('|');
// the result chosen for this game in the current way of playing
const jpTip = (g) => (S.jpMode === 'b' ? g.pickB || g.pick : S.jpMode === 'doubles' && g.useDouble ? g.double : g.pick);
function jpLive(g) {
  const tip = jpTip(g);
  const fx = S.scores?.fixtures || [];
  const f = (g.fixtureId && fx.find((x) => x.id === g.fixtureId)) || fx.find((x) => x.jk && x.jk === jpKey(g));
  if (g.result) return { st: tip.includes(g.result) ? 'won' : 'lost', score: g.score, result: g.result };
  if (!f) return { st: new Date(g.kickoff) <= new Date() ? 'started' : 'pending' };
  const base = { kickoff: f.kickoff, league: f.league };
  if (DONE_ST.includes(f.status) && f.hg != null) {
    const sc = f.ft || [f.hg, f.ag]; // jackpots count the 90-minute result
    const o = sc[0] > sc[1] ? '1' : sc[0] === sc[1] ? 'X' : '2';
    return { ...base, st: tip.includes(o) ? 'won' : 'lost', score: sc, result: o };
  }
  if (LIVE_ST.includes(f.status)) {
    const sc = [f.hg ?? 0, f.ag ?? 0], o = sc[0] > sc[1] ? '1' : sc[0] === sc[1] ? 'X' : '2';
    return { ...base, st: 'live', score: sc, minute: f.status === 'HT' ? 'HT' : f.elapsed ? f.elapsed + "'" : 'Live', result: o };
  }
  return { ...base, st: 'pending' };
}
function jpRow(g) {
  const dbl = S.jpMode === 'doubles' && g.useDouble;
  const tip = jpTip(g);
  const lv = jpLive(g);
  const st = lv.st;
  const changedB = S.jpMode === 'b' && g.switchedB;
  const onTrack = st === 'live' && lv.result && tip.includes(lv.result);
  const mark = resultPill(st, '', st === 'live' ? onTrack : null);
  const scoreBox = lv.score ? h('span', { class: 'jp-scorebox' + (st === 'live' ? ' live' : '') }, h('b', {}, `${lv.score[0]}–${lv.score[1]}`), h('small', {}, st === 'live' ? (lv.minute || 'Live') : 'FT')) : null;
  const bar = !g.noData ? h('div', { class: 'jp-bar', 'aria-label': `Chances: home ${pct(g.p1)}, draw ${pct(g.px)}, away ${pct(g.p2)}` },
    h('span', { style: `width:${g.p1}%`, class: tip.includes('1') ? 'on' : '' }, pct(g.p1)),
    h('span', { style: `width:${g.px}%`, class: tip.includes('X') ? 'on' : '' }, pct(g.px)),
    h('span', { style: `width:${g.p2}%`, class: tip.includes('2') ? 'on' : '' }, pct(g.p2))) : h('div', { class: 'small' }, 'Little data for this game — covered with a double');
  return h('details', { class: 'jp-row' + (st === 'won' ? ' won' : st === 'lost' ? ' lost' : st === 'live' ? (onTrack ? ' live up' : ' live down') : '') },
    h('summary', {},
      h('span', { class: 'jp-n' }, g.n),
      h('div', { class: 'jp-teams' },
        h('div', {}, g.home, ' v ', g.away),
        h('div', { class: 'small' }, ((lv.kickoff || g.kickoff) ? fmtDT(lv.kickoff || g.kickoff) : '') + ((lv.league || g.league) ? ' · ' + (lv.league || g.league) : ''))),
      scoreBox, h('span', { style: 'display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex:none' }, h('span', { class: 'jp-tip' + (dbl ? ' dbl' : changedB ? ' alt' : '') }, tip), mark)),
    h('div', { class: 'jp-body' }, bar,
      g.pick ? h('div', { class: 'small' }, `Set A: ${g.pick} (${pct(g.pickP)})` + (g.pickB ? ` · Set B: ${g.pickB} (${pct(g.pickBP)})` : '') + (g.useDouble ? ` · double ${g.double} covers ${pct(g.doubleP)}` : '')) : null,
      g.why && g.why.length ? h('ul', { class: 'why-list' }, g.why.map((t) => h('li', {}, t))) : null));
}
function renderJackpot() {
  const d = S.jackpot;
  if (!d) return mount(h('div', { class: 'stack' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })));
  S.jpMode = S.jpMode || 'single';
  if (!d.jackpots || !d.jackpots.length) return mount(h('div', { class: 'stack' }, h('h1', {}, 'Jackpot predictions'), h('div', { class: 'panel' }, 'This week\'s jackpot games will appear here soon.')));
  const parts = d.jackpots.map((j) => {
    const tips = j.games.map(jpTip);
    const nD = j.games.filter((g) => g.useDouble).length, n3 = j.games.filter((g) => g.noData).length;
    const correct = j.games.filter((g) => jpLive(g).st === 'won').length;
    const settled = j.games.filter((g) => ['won', 'lost'].includes(jpLive(g).st)).length;
    const liveNow = j.games.filter((g) => jpLive(g).st === 'live');
    const liveUp = liveNow.filter((g) => jpTip(g).includes(jpLive(g).result)).length;
    const upd = S.scores?.updatedAt ? fmtTime(S.scores.updatedAt) : null;
    const label = S.jpMode === 'b' ? 'Set B' : S.jpMode === 'doubles' ? 'Set A with doubles' : 'Set A';
    const copy = () => { const t = `${j.name} (Pitchwise ${label})\n` + j.games.map((g, i) => `${g.n}. ${g.home} v ${g.away}: ${tips[i]}`).join('\n'); navigator.clipboard?.writeText(t).then(() => toast('Picks copied'), () => toast('Could not copy')); };
    return h('section', { class: 'stack', style: 'gap:10px' },
      h('div', { class: 'panel' },
        h('div', { class: 'eyebrow' }, 'FREE · ' + j.games.length + ' GAMES'),
        h('h2', { style: 'margin:4px 0' }, j.name),
        h('div', { class: 'small' }, j.firstKickoff ? 'Closes at first kick-off: ' + fmtDT(j.firstKickoff) : ''),
        h('div', { class: 'chips', role: 'tablist', style: 'margin-top:10px' },
          h('button', { class: 'chip', role: 'tab', 'aria-selected': String(S.jpMode === 'single'), onclick: () => { S.jpMode = 'single'; renderJackpot(); } }, 'Set A'),
          j.games.some((g) => g.pickB) ? h('button', { class: 'chip', role: 'tab', 'aria-selected': String(S.jpMode === 'b'), onclick: () => { S.jpMode = 'b'; renderJackpot(); } }, 'Set B') : null,
          h('button', { class: 'chip', role: 'tab', 'aria-selected': String(S.jpMode === 'doubles'), onclick: () => { S.jpMode = 'doubles'; renderJackpot(); } }, `${nD} doubles · ${j.lines.toLocaleString()} lines`)),
        liveNow.length ? h('div', { class: 'jp-livebar' }, h('span', { class: 'dot-live' }), `${liveNow.length} game${liveNow.length > 1 ? 's' : ''} live · ${liveUp} pick${liveUp === 1 ? '' : 's'} winning right now`, upd ? h('span', { class: 'small' }, ` · scores ${upd}`) : null,
          h('button', { class: 'linkbtn', onclick: async (e) => { e.target.disabled = true; await loadScores(); renderJackpot(); toast('Scores updated'); } }, 'Refresh')) : null,
        j.games.some((g) => { const t = new Date(g.kickoff); return t <= new Date() && new Date() - t < 3 * 3600e3; }) ? freshness() : null,
        h('div', { class: 'small', style: 'margin-top:8px' },
          settled ? h('b', {}, `${correct} passed · ${settled - correct} failed`, ` of ${settled} finished. `) : '',
          (S.jpMode === 'b' ? `Set B is a second ticket: it keeps Set A's strongest picks and switches the ${j.switchedB} closest games (purple) to their next most likely result, so playing both covers two results on those games. Expect about ${Math.round(j.expectedCorrectB)} of ${j.games.length} correct.` : `We expect about ${Math.round(j.expectedCorrect)} of ${j.games.length} correct with Set A.`) + (n3 ? ` ${n3} game(s) have little data, so we always cover them with a double.` : '')),
        h('button', { class: 'btn ghost', style: 'margin-top:10px', onclick: copy }, 'Copy ' + label + ' picks')),
      ...j.games.map(jpRow));
  });
  mount(h('div', { class: 'layout' }, h('div', { class: 'stack' },
    h('div', {}, h('div', { class: 'eyebrow' }, h('span', { class: 'dot-live' }), 'SportPesa Kenya jackpots'), h('h1', {}, 'Jackpot predictions')),
    ...parts,
    h('div', { class: 'panel small' }, 'Each game is analysed with our ratings model, cross-checked with bookmaker odds where available. Getting every game right is very hard, so even strong picks rarely win the full jackpot — aim for the bonuses and only stake what you can afford. 18+ only. Pitchwise is independent and not linked to SportPesa.')),
    h('aside', { class: 'stack' }, promoPanel())));
}

async function route() {
  const page = (location.hash || '#picks').slice(1);
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === page));
  if (page === 'account') { openAccount(); history.replaceState(null, '', '#picks'); return route(); }
  try {
    if (page === 'mybets') { renderMyBets(); await Promise.all([loadScores(), S.picks ? null : loadPicks()]); renderMyBets(); }
    else if (page === 'live') { renderLive(); await Promise.all([loadScores(), S.picks ? null : loadPicks()]); renderLive(); }
    else if (page === 'results') { renderResults(); await loadResults(); renderResults(); }
    else if (page === 'premium') { renderPremium(); await Promise.all([loadPlans(), S.results ? null : loadResults().catch(() => {})]); renderPremium(); }
    else if (page === 'jackpot') { renderJackpot(); await Promise.all([loadJackpot(), S.scores ? null : loadScores()]); renderJackpot(); }
    else { renderPicks(); await Promise.all([S.picks ? null : loadPicks(), S.scores ? null : loadScores()]); renderPicks(); }
  } catch (e) {
    mount(h('div', { class: 'panel' }, 'Could not load — check your connection and try again.'));
  }
}

document.getElementById('accountBtn').addEventListener('click', () => openAccount());
const curSel = document.getElementById('curSel'); curSel.value = S.cur; curSel.addEventListener('change', (e) => setCur(e.target.value));
document.getElementById('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') e.target.close(); });
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); });

// ---------- visitors (anonymous: country only) ----------
async function countVisit() {
  try {
    if (sessionStorage.getItem('pw_hit')) return;
    let vid = null;
    try { vid = localStorage.getItem('pw_vid'); if (!vid) { vid = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 24); localStorage.setItem('pw_vid', vid); } } catch (e) { vid = Math.random().toString(36).slice(2, 20) + 'x0000000'; }
    await api('/api/hit', { method: 'POST', body: { vid } });
    sessionStorage.setItem('pw_hit', '1');
  } catch (e) { /* counting is optional */ }
}
async function loadStats() { try { S.stats = await api('/api/stats'); } catch (e) { S.stats = null; } renderFootStats(); }
const flag = (cc) => (/^[A-Z]{2}$/.test(cc) && cc !== 'XX' ? String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '🌍');
const countryName = (cc) => { try { return cc === 'XX' ? 'Other' : new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' }).of(cc); } catch (e) { return cc; } };
const fmtN = (n) => Number(n || 0).toLocaleString();
function renderFootStats() {
  const el = document.getElementById('visitStats');
  const st = S.stats;
  if (!el) return;
  if (!st || !st.total) { el.textContent = ''; return; }
  const nc = st.countriesAllTime || st.countries.length;
  el.textContent = `👁 ${fmtN(st.total)} visitor${st.total === 1 ? '' : 's'} · ${fmtN(st.today?.visitors)} today · ${fmtN(nc)} countr${nc === 1 ? 'y' : 'ies'}`;
}
function statsPanel() {
  const st = S.stats;
  if (!st || !st.total) return null;
  const max = Math.max(...st.countries.map((c) => c.visitors), 1);
  return h('section', { class: 'panel' }, h('h2', {}, 'Visitors'),
    h('div', { class: 'stats', style: 'margin:8px 0 12px' },
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Total visitors'), h('b', {}, fmtN(st.total))),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Visitors today'), h('b', {}, fmtN(st.today?.visitors))),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Page visits today'), h('b', {}, fmtN(st.today?.views))),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Countries'), h('b', {}, fmtN(st.countriesAllTime || st.countries.length)))),
    h('div', { class: 'small', style: 'margin-bottom:6px' }, 'Where visitors come from (last 30 days)'),
    h('div', { class: 'cc-list' }, st.countries.map((c) => h('div', { class: 'cc-row' },
      h('span', { class: 'cc-name' }, h('span', { 'aria-hidden': 'true' }, flag(c.country) + ' '), countryName(c.country)),
      h('span', { class: 'cc-bar' }, h('i', { style: `width:${Math.max(3, (c.visitors / max) * 100)}%` })),
      h('b', { class: 'cc-n' }, fmtN(c.visitors))))),
    h('p', { class: 'small', style: 'margin:8px 0 0' }, 'Counted anonymously: only the country is recorded, never names or IP addresses.'));
}

(async function init() {
  const q = new URLSearchParams(location.search);
  if (q.has('premium')) {
    history.replaceState(null, '', location.pathname + (q.get('premium') === '1' ? '#picks' : '#premium'));
    setTimeout(() => toast(q.get('premium') === '1' ? 'Payment received — Premium is active!' : 'Payment was not completed. Please try again.'), 600);
  }
  await loadFx();
  route();
  countVisit().then(loadStats);
  loadScores().then(updateBetCount);
  let last = Date.now();
  setInterval(async () => {
    const mine = new Set(readBets().map((b) => b.fixtureId));
    const busy = (S.scores?.fixtures || []).some((f) => LIVE_ST.includes(f.status) || (f.status === 'NS' && Math.abs(new Date(f.kickoff) - Date.now()) < 20 * 60e3));
    if (Date.now() - last < (busy ? 60e3 : 5 * 60e3) || document.hidden) return;
    last = Date.now();
    try {
      await Promise.all([loadPicks(), loadScores()]);
      const pg = (location.hash || '#picks').slice(1);
      if (pg === 'picks') renderPicks(); else if (pg === 'jackpot') renderJackpot(); else if (pg === 'live') renderLive(); else if (pg === 'mybets') renderMyBets();
      updateBetCount();
    } catch (e) {}
  }, 15e3);
})();
