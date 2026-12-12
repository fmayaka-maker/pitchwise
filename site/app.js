'use strict';
// Free website edition (GitHub Pages): data comes from ./data/*.json, refreshed by GitHub Actions.
(function () {
  const PLANS = [{ id: 'week', name: 'Weekly', days: 7, kes: 299, usd: 2.3 }, { id: 'month', name: 'Monthly', days: 30, kes: 999, usd: 7.7 }, { id: 'year', name: 'Season (12 months)', days: 365, kes: 7499, usd: 58 }];
  const files = { '/api/picks': 'data/picks.json', '/api/results': 'data/results.json', '/api/fx': 'data/fx.json' };
  const real = window.fetch.bind(window);
  window.fetch = async function (url, opts) {
    const u = String(url);
    if (!u.startsWith('/api/')) return real(url, opts);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (files[u]) { const r = await real(files[u] + '?t=' + Math.floor(Date.now() / 6e4), { cache: 'no-store' }); const d = await r.json(); return json(u === '/api/picks' ? { ...d, user: null } : d); }
    if (u === '/api/plans') return json({ plans: PLANS, methods: { mpesa: false, card: false, demo: false } });
    if (u === '/api/me') return json({ user: null });
    return json({ error: 'Accounts and payments open soon.' }, 503);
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
function money(amount, cur) { const c = CUR[cur]; return c.sym + Number(amount).toLocaleString(undefined, { minimumFractionDigits: c.dp, maximumFractionDigits: c.dp }); }
function setCur(c) { S.cur = c; S.stake = null; try { localStorage.setItem('pw_cur', c); } catch (e) {} document.getElementById('curSel').value = c; route(); }

const S = { cur: defaultCur(), fx: null, stake: null, user: null, picks: null, results: null, plans: null, league: 'All', resultsLeague: null, plan: 'month', method: null };
const LEAGUES = ['All', 'Champions League', 'Premier League', 'LaLiga', 'Serie A', 'Bundesliga', 'Ligue 1'];
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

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
  tick: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#C6F432" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  crown: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#C6F432" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"/></svg>',
};
const icon = (name) => { const s = h('span', { style: 'display:inline-flex' }); s.innerHTML = ICONS[name]; return s; };
const hue = (name) => [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const teamColor = (name) => `hsl(${hue(name)} 55% 42%)`;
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
  pill.querySelector('span').textContent = S.user?.premium ? 'Premium' : 'Go Premium';
  const note = document.getElementById('dataNote');
  if (S.picks) {
    const src = S.picks.source === 'demo' ? 'Demo data saved 8 Dec 2026' : 'Live data';
    note.textContent = `${src} · updated ${S.picks.updatedAt ? new Date(S.picks.updatedAt).toLocaleString() : '—'} · times in your local time zone (${TZ}). Odds shown are bookmaker odds where available, otherwise fair odds (100 ÷ win chance).`;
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

function slipLeg(l) {
  const st = legStatus(l);
  const ic = h('span', { class: 'leg-ic ' + st, 'aria-label': LEG_LABEL[st] }); ic.innerHTML = LEG_ICON[st];
  const right = st === 'live'
    ? h('span', { class: 'leg-score live' }, l.score ? `${l.score[0]}–${l.score[1]}` : 'Live', l.minute ? h('small', {}, ' ' + l.minute) : null)
    : (st === 'won' || st === 'lost') && l.score ? h('span', { class: 'leg-score' }, `FT ${l.score[0]}–${l.score[1]}`)
    : h('span', { class: 'small' }, when(l.kickoff));
  if (l.locked) {
    return h('a', { class: 'leg locked', href: '#premium' }, h('span', { class: 'leg-ic' }, icon('lock')),
      h('span', { class: 'leg-main' }, h('span', { class: 'teamline' }, `${l.home} v ${l.away}`), h('span', { class: 'small' }, `${l.league} · tip unlocks with Premium`)),
      h('span', { class: 'leg-side' }, right));
  }
  return h('button', { class: 'leg ' + st, onclick: () => openMatch(l) }, ic,
    h('span', { class: 'leg-main' }, h('span', { class: 'teamline' }, `${l.home} v ${l.away}`), h('span', { class: 'small' }, `${l.league} · ${l.market || 'Match result'}`), h('b', { style: 'font-size:14px' }, l.tip),
      l.probability ? h('span', { class: 'leg-chance' }, h('span', { class: 'bar' }, h('i', { style: `width:${l.probability}%` })), h('span', {}, pct(l.probability) + ' chance')) : null),
    h('span', { class: 'leg-side' }, h('span', { class: 'odds' }, odds(l.odds)), l.bestBook ? h('span', { class: 'book' }, l.bestBook) : null, right));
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
  const premium = s.kind === 'value';
  const hidden = s.legs.some((l) => l.locked);
  return h('section', { class: 'slip' + (compact ? ' compact' : '') + (premium ? ' premium' : ''), 'aria-label': premium ? 'Premium slip' : 'Free safe slip' },
    h('div', { class: 'row' },
      h('div', {}, h('span', { class: 'badge' + (premium ? ' gold' : '') }, premium ? `PREMIUM · BIG ODDS · ${s.legs.length} GAMES` : `FREE SLIP · ${s.legs.length} GAMES`),
        !compact && s.chance ? h('div', { class: 'chance-big' }, h('b', {}, '≈ ' + Math.round(s.chance) + '%'), h('span', { class: 'small' }, ` chance all ${s.legs.length} win`)) : null,
        compact ? h('div', { class: 'small', style: 'margin-top:6px' }, new Date(s.legs[0].kickoff).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })) : null),
      h('div', { style: 'text-align:right' }, h('div', { class: 'small' }, 'Total odds'), h('div', { class: 'big-odds', style: 'font-size:28px' }, odds(s.totalOdds)))),
    banner,
    h('div', { class: 'legs' }, s.legs.map(slipLeg)),
    compact || hidden ? null : stakeBox(s),
    hidden && !compact ? h('a', { class: 'btn', href: '#premium', style: 'display:flex;align-items:center;justify-content:center' }, 'Unlock the big-odds slip') : null,
    compact || hidden ? null : h('p', { class: 'small', style: 'margin:0' }, premium
      ? `Bigger odds, bigger risk: about a ${Math.round(s.chance)}% chance all ${s.legs.length} win.`
      : `Total odds kept between 3 and 4, built from the steadiest markets with the highest combined chance (every leg at least ${s.legs.reduce((m, l) => Math.min(m, Math.round(l.probability)), 100)}% likely), using bookmaker-market probabilities with the margin removed where available. Even safe picks lose sometimes, and every game is ticked ✓ or crossed ✗ here as soon as it ends. ${s.legs.some((l) => l.bestBook) ? 'Best odds across 1xBet, Bet365, Pinnacle, Betway and others.' : 'Fair odds shown until bookmaker prices are on.'}`));
}

function pickCard(p) {
  const teams = h('div', { class: 'teams' },
    h('div', { class: 'teamline' }, h('span', { class: 'tdot', style: `background:${teamColor(p.home)}` }), p.home),
    h('div', { class: 'teamline' }, h('span', { class: 'tdot', style: `background:${teamColor(p.away)}` }), p.away));
  const meta = h('div', { class: 'meta' }, h('span', {}, p.league, p.free && !S.user?.premium ? h('span', { class: 'tag-free' }, 'FREE') : null), h('span', {}, when(p.kickoff)));
  if (p.locked) {
    return h('a', { class: 'card locked', href: '#premium', 'aria-label': `${p.home} vs ${p.away} — Premium pick` }, meta,
      h('div', { class: 'row', style: 'margin-top:10px' }, teams, h('span', { class: 'lockpill' }, icon('lock'), 'Premium')));
  }
  return h('button', { class: 'card', onclick: () => openMatch(p) }, meta,
    h('div', { class: 'row', style: 'margin-top:10px' }, teams,
      h('div', { style: 'text-align:right' }, h('div', { class: 'small' }, p.tip), h('span', { class: 'odds' }, odds(p.odds)))),
    h('div', { class: 'row', style: 'margin-top:12px;gap:10px' }, h('div', { class: 'bar' }, h('i', { style: `width:${p.probability}%` })), h('span', { class: 'conf' }, pct(p.probability))));
}

function promoPanel() {
  if (S.user?.premium) return h('div', { class: 'premium-ok' }, icon('crown'), h('div', {}, h('b', {}, 'Premium active'), h('div', { class: 'small' }, 'Until ' + new Date(S.user.premiumUntil).toLocaleDateString())));
  return h('div', { class: 'panel stack', style: 'gap:12px' },
    h('span', { class: 'badge', style: 'align-self:flex-start' }, 'PREMIUM'),
    h('h2', {}, 'Unlock every pick, every day'),
    h('ul', { class: 'benefits' }, ['All daily predictions', 'Value alerts on bookmaker odds', 'Safer double-chance options', 'No ads'].map((t) => h('li', {}, icon('tick'), t))),
    h('a', { class: 'btn', href: '#premium', style: 'display:flex;align-items:center;justify-content:center' }, 'See plans from ' + money(S.cur === 'KES' ? 299 : conv(299, 'KES', S.cur), S.cur)));
}

function renderPicks() {
  const d = S.picks;
  if (!d) return mount(h('div', { class: 'stack' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })));
  const list = d.picks.filter((p) => S.league === 'All' || p.league === S.league);
  const chips = h('div', { class: 'chips', role: 'tablist', 'aria-label': 'Leagues' },
    LEAGUES.map((l) => h('button', { class: 'chip', role: 'tab', 'aria-selected': String(l === S.league), onclick: () => { S.league = l; renderPicks(); } }, l)));
  const lockedCount = d.picks.filter((p) => p.locked).length;
  const main = h('div', { class: 'stack' },
    h('div', {}, h('div', { class: 'eyebrow' }, h('span', { class: 'dot-live' }), d.source === 'demo' ? 'Real fixtures · saved snapshot' : 'Live fixtures · updated automatically'),
      h('h1', {}, d.slip ? `Free slip · odds ${odds(d.slip.totalOdds)}` : "Today's top picks")),
    d.slip ? slipCard(d.slip) : null,
    d.premiumSlip && !S.user?.premium ? slipCard(d.premiumSlip) : null,
    d.error && !d.picks.length ? h('div', { class: 'panel' }, 'Fixtures are refreshing — please check back in a few minutes.') : null,
    d.pickOfTheDay ? heroCard(d.pickOfTheDay) : null,
    list.length ? h('h2', {}, 'More predictions') : null,
    list.length ? chips : null,
    list.length ? h('div', { class: 'grid' }, list.map(pickCard)) : d.picks.length ? h('div', { class: 'panel small' }, 'No more predictions for this league in the next few days.') : null,
    lockedCount && !S.user?.premium ? h('a', { class: 'btn ghost', href: '#premium', style: 'display:flex;align-items:center;justify-content:center' }, `Unlock ${lockedCount} more predictions with Premium`) : null);
  mount(h('div', { class: 'layout' }, main, h('aside', { class: 'stack' }, promoPanel())));
}

function booksPanel(p) {
  const rows = Object.entries(p.books).sort((a, b) => b[1] - a[1]);
  const c = CUR[S.cur];
  return h('section', { class: 'panel' }, h('h2', {}, 'Compare bookmakers'),
    h('p', { class: 'small', style: 'margin:4px 0 8px' }, `${p.tip} · return on ${money(c.stake, S.cur)}`),
    rows.map(([name, o], i) => h('div', { class: 'mk-row' + (i === 0 ? ' on' : ''), style: 'grid-template-columns:minmax(0,1fr) 54px 90px' },
      h('span', { class: 'mk-label' }, name, i === 0 ? h('span', { class: 'tag-free', style: 'color:var(--accent);border-color:var(--accent-line)' }, 'BEST') : null),
      h('span', { class: 'mk-odds' }, odds(o)),
      h('span', { class: 'mk-pct' }, money(c.stake * o, S.cur)))));
}

function marketsPanel(p) {
  const groups = [...new Set(p.markets.map((m) => m.group))];
  return h('section', { class: 'panel' }, h('h2', {}, 'All markets'),
    h('p', { class: 'small', style: 'margin:4px 0 8px' }, 'Chance from our score model · odds are the best price across major bookmakers where available, otherwise fair odds.'),
    groups.map((g) => h('div', { class: 'mk-group' }, h('div', { class: 'mk-title' }, g),
      p.markets.filter((m) => m.group === g).map((m) => h('div', { class: 'mk-row' + (m.code === p.code ? ' on' : '') },
        h('span', { class: 'mk-label' }, m.label, m.code === p.code ? h('span', { class: 'tag-free', style: 'color:var(--accent);border-color:var(--accent-line)' }, 'PICK') : null),
        h('span', { class: 'mk-bar' }, h('i', { style: `width:${m.probability}%` })),
        h('span', { class: 'mk-pct' }, pct(m.probability)),
        h('span', { class: 'mk-odds' }, odds(m.odds), m.bestBook ? h('small', {}, m.bestBook) : null))))));
}

function openMatch(p) {
  const dlg = document.getElementById('sheet');
  const pr = p.probs;
  dlg.replaceChildren(
    h('div', { class: 'row' }, h('span', { class: 'small' }, `${p.league} · ${when(p.kickoff)}`), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('cross'))),
    h('div', { class: 'teams-big', style: 'margin-bottom:8px' }, h('div', { class: 'team' }, crest(p.home, 56), p.home), h('div', { class: 'vs' }, 'vs'), h('div', { class: 'team' }, crest(p.away, 56), p.away)),
    h('div', { class: 'stack', style: 'gap:12px' },
      h('section', { class: 'panel' }, h('h2', { id: 'sheetTitle' }, 'Win probability'),
        h('div', { class: 'split' }, h('div', { style: `width:${pr.home}%;background:var(--accent)` }), h('div', { style: `width:${pr.draw}%;background:var(--grey)` }), h('div', { style: `width:${pr.away}%;background:var(--blue)` })),
        h('div', { class: 'three' }, h('div', {}, 'Home', h('b', {}, pct(pr.home))), h('div', { style: 'text-align:center' }, 'Draw', h('b', {}, pct(pr.draw))), h('div', { style: 'text-align:right' }, 'Away', h('b', {}, pct(pr.away))))),
      h('section', { class: 'panel', style: 'border-color:#3B4A16' },
        h('div', { class: 'small', style: 'color:var(--accent);font-weight:700;letter-spacing:1px' }, 'OUR PICK' + (p.market ? ' · ' + p.market.toUpperCase() : '')),
        h('div', { class: 'row', style: 'margin-top:6px' },
          h('div', {}, h('div', { style: 'font-size:18px;font-weight:600' }, p.tip),
            h('div', { class: 'small' }, `Chance ${pct(p.probability)} · fair odds ${odds(p.fairOdds)}`, p.bookOdds ? ` · bookmaker ${odds(p.bookOdds)}` : '')),
          h('div', { class: 'big-odds', style: 'font-size:26px' }, odds(p.odds))),
        p.value != null ? h('div', { class: 'small', style: 'margin-top:6px' }, p.value > 0 ? `Value edge +${Math.round(p.value * 100)}% vs bookmaker` : 'Bookmaker price is below our fair odds — consider the safer option') : null),
      p.xg ? h('p', { class: 'small', style: 'margin:0' }, `Expected goals: ${p.home} ${p.xg.home.toFixed(1)} – ${p.xg.away.toFixed(1)} ${p.away}`) : null,
      p.books ? booksPanel(p) : null,
      p.markets ? marketsPanel(p) : null,
      p.doubleChance ? h('section', { class: 'panel row' },
        h('div', {}, h('div', { style: 'font-weight:500' }, 'Safer: ' + p.doubleChance.tip), h('div', { class: 'small' }, 'Chance ' + pct(p.doubleChance.probability))),
        h('span', { class: 'score', style: 'background:var(--line);border-radius:8px;padding:5px 10px' }, odds(p.doubleChance.fairOdds))) : null,
      h('p', { class: 'note' }, '18+ · Compare with your bookmaker before betting. Predictions are not guarantees.')));
  dlg.showModal();
}

// ---------- results ----------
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
        h('div', { style: 'text-align:right' }, h('div', { class: 'score' }, odds(p.odds)), h('div', { class: 'small', style: `color:${p.result === 'won' ? 'var(--accent)' : 'var(--lost)'};font-weight:600` }, p.result === 'won' ? 'Won' : 'Lost')))))
    : h('div', { class: 'panel' }, h('b', {}, 'Our track record starts with the current picks.'), h('div', { class: 'small' }, 'Every published pick is settled automatically after full time and shown here — wins and losses.'));
  mount(h('div', { class: 'stack' },
    h('div', {}, h('div', { class: 'eyebrow' }, 'Fully transparent · every pick logged'), h('h1', {}, 'Results')),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Free safe slips won'), h('b', {}, r.slips ? `${r.slipsWon} of ${r.slips}` : '—')),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Premium slips won'), h('b', {}, r.premiumSlips ? `${r.premiumSlipsWon} of ${r.premiumSlips}` : '—')),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Hit rate'), h('b', {}, r.hitRate == null ? '—' : r.hitRate + '%')),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Picks settled'), h('b', {}, r.picks)),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Won'), h('b', {}, r.won)),
      h('div', { class: 'stat' }, h('span', { class: 'small' }, 'Profit (1 unit/pick)'), h('b', { style: `color:${r.profitUnits >= 0 ? 'var(--accent)' : 'var(--lost)'}` }, (r.profitUnits > 0 ? '+' : '') + r.profitUnits))),
    (d.slips || []).length ? h('h2', {}, 'Past slips') : null,
    (d.slips || []).length ? h('div', { class: 'grid' }, d.slips.map((s) => slipCard(s, true))) : null,
    h('h2', {}, 'Settled picks'), settled,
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
  const m = S.plans.methods;
  const available = [m.mpesa && ['mpesa', 'M-Pesa'], m.card && ['card', 'Card'], !m.mpesa && !m.card && m.demo && ['demo', 'Test payment']].filter(Boolean);
  const plan = S.plans.plans.find((p) => p.id === S.plan);
  const err = h('p', { class: 'err', role: 'alert' });
  const phone = h('input', { class: 'input', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '07XX XXX XXX', id: 'phone' });
  const payBtn = h('button', { class: 'btn' }, available.length ? `Pay ${money(plan.kes, 'KES')}${S.method === 'mpesa' ? ' with M-Pesa' : S.method === 'card' ? ' by card' : ''}` : 'Payments open soon');
  if (!available.length) payBtn.disabled = true;
  payBtn.addEventListener('click', () => pay({ phone: phone.value, err, btn: payBtn }));

  if (S.user?.premium) {
    return mount(h('div', { class: 'stack', style: 'max-width:560px' },
      h('h1', {}, 'You are Premium'), h('div', { class: 'premium-ok' }, icon('crown'), h('div', {}, h('b', {}, 'All picks unlocked'), h('div', { class: 'small' }, 'Active until ' + new Date(S.user.premiumUntil).toLocaleString()))),
      h('a', { class: 'btn', href: '#picks', style: 'display:flex;align-items:center;justify-content:center' }, "See today's picks"),
      h('p', { class: 'small' }, 'Paying again adds time on top of your current plan.'),
      planList(), payBlock()));
  }
  mount(h('div', { class: 'stack', style: 'max-width:560px' },
    h('div', {}, h('span', { class: 'badge' }, 'PITCHWISE PREMIUM'), h('h1', { style: 'margin-top:12px' }, 'Every pick, every league, every day.')),
    h('ul', { class: 'benefits' }, ['Unlock all daily predictions', 'Value alerts when bookmaker odds beat our model', 'Safer double-chance options on every game', 'No ads, early access to picks'].map((t) => h('li', {}, icon('tick'), t))),
    planList(), payBlock(), h('p', { class: 'note' }, 'One-off payment for the period chosen — no automatic renewal. 18+ only. Premium gives better analysis, not guaranteed wins.')));

  function planList() {
    return h('div', { class: 'plans', role: 'radiogroup', 'aria-label': 'Choose a plan' }, S.plans.plans.map((p) =>
      h('button', { class: 'plan', role: 'radio', 'aria-checked': String(p.id === S.plan), onclick: () => { S.plan = p.id; renderPremium(); } },
        h('span', { class: 'radio' }),
        h('span', { style: 'flex:1' }, h('b', { style: 'display:block' }, p.name), h('span', { class: 'small' }, `${p.days} days`)),
        h('span', {}, h('span', { class: 'price', style: 'display:block' }, money(S.cur === 'KES' ? p.kes : conv(p.kes, 'KES', S.cur), S.cur)), h('span', { class: 'small' }, Object.keys(CUR).filter((k) => k !== S.cur).map((k) => '≈ ' + money(conv(p.kes, 'KES', k), k)).join(' · '))))));
  }
  function payBlock() {
    return h('div', { class: 'stack', style: 'gap:12px' },
      available.length > 1 ? h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Payment method', style: `grid-template-columns:repeat(${available.length},minmax(0,1fr))` },
        available.map(([id, label]) => h('button', { role: 'radio', 'aria-checked': String(id === S.method), onclick: () => { S.method = id; renderPremium(); } }, label))) : null,
      S.method === 'mpesa' ? h('label', { class: 'field' }, 'M-Pesa phone number', phone) : null,
      S.method === 'card' ? h('p', { class: 'small', style: 'margin:0' }, 'You will be taken to Paystack’s secure checkout (Visa, Mastercard and more).') : null,
      S.method === 'demo' ? h('p', { class: 'small', style: 'margin:0' }, 'Test mode: no money is taken. Add M-Pesa or Paystack keys to accept real payments.') : null,
      payBtn, err);
  }
}

async function pay({ phone, err, btn }) {
  if (!S.user) { openAccount('Create a free account to continue to payment.'); return; }
  err.textContent = ''; btn.disabled = true; const label = btn.textContent; btn.textContent = 'Starting payment…';
  try {
    const r = await api('/api/pay', { method: 'POST', body: { plan: S.plan, method: S.method, phone } });
    if (r.redirect) { location.href = r.redirect; return; }
    if (S.method === 'demo') { await afterPaid(); return; }
    btn.textContent = 'Waiting for M-Pesa confirmation…';
    toast(r.message || 'Check your phone');
    await waitForPayment(r.reference);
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
function openAccount(intro) {
  const dlg = document.getElementById('sheet');
  if (S.user) {
    dlg.replaceChildren(h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('h2', { id: 'sheetTitle' }, 'Your account'), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('cross'))),
      h('div', {}, S.user.email), h('div', { class: 'small' }, S.user.premium ? 'Premium until ' + new Date(S.user.premiumUntil).toLocaleDateString() : 'Free plan'),
      !S.user.premium ? h('a', { class: 'btn', href: '#premium', onclick: () => dlg.close(), style: 'display:flex;align-items:center;justify-content:center' }, 'Go Premium') : null,
      h('button', { class: 'btn ghost', onclick: async () => { await api('/api/auth/logout', { method: 'POST' }); dlg.close(); S.user = null; await loadPicks(); route(); } }, 'Log out')));
    return dlg.showModal();
  }
  let mode = 'register';
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', required: true });
  const pass = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: '8', required: true });
  const err = h('p', { class: 'err', role: 'alert' });
  const title = h('h2', { id: 'sheetTitle' });
  const submit = h('button', { class: 'btn', type: 'submit' });
  const swap = h('button', { class: 'btn ghost', type: 'button', onclick: () => { mode = mode === 'register' ? 'login' : 'register'; paint(); } });
  function paint() {
    title.textContent = mode === 'register' ? 'Create your free account' : 'Log in';
    submit.textContent = mode === 'register' ? 'Create account' : 'Log in';
    swap.textContent = mode === 'register' ? 'I already have an account' : 'New here? Create an account';
    pass.setAttribute('autocomplete', mode === 'register' ? 'new-password' : 'current-password');
  }
  const form = h('form', { class: 'stack', style: 'gap:12px', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; submit.disabled = true;
    try {
      const r = await api('/api/auth/' + mode, { method: 'POST', body: { email: email.value, password: pass.value } });
      S.user = r.user; dlg.close(); toast('Welcome to Pitchwise'); await loadPicks(); route();
    } catch (ex) { err.textContent = ex.message; }
    submit.disabled = false;
  } },
    h('div', { class: 'row' }, title, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('cross'))),
    intro ? h('p', { class: 'small', style: 'margin:0' }, intro) : null,
    h('label', { class: 'field' }, 'Email', email), h('label', { class: 'field' }, 'Password (8+ characters)', pass),
    err, submit, swap, h('p', { class: 'note' }, 'By continuing you confirm you are 18 or older.'));
  paint();
  dlg.replaceChildren(form);
  dlg.showModal();
}

// ---------- router ----------
async function route() {
  const page = (location.hash || '#picks').slice(1);
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === page));
  if (page === 'account') { openAccount(); history.replaceState(null, '', '#picks'); return route(); }
  try {
    if (page === 'results') { renderResults(); await loadResults(); renderResults(); }
    else if (page === 'premium') { renderPremium(); await loadPlans(); renderPremium(); }
    else { renderPicks(); if (!S.picks) await loadPicks(); renderPicks(); }
  } catch (e) {
    mount(h('div', { class: 'panel' }, 'Could not load — check your connection and try again.'));
  }
}

document.getElementById('accountBtn').addEventListener('click', () => openAccount());
const curSel = document.getElementById('curSel'); curSel.value = S.cur; curSel.addEventListener('change', (e) => setCur(e.target.value));
document.getElementById('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') e.target.close(); });
window.addEventListener('hashchange', route);

(async function init() {
  const paid = new URLSearchParams(location.search).get('paid');
  if (paid) {
    history.replaceState(null, '', '/#premium');
    try { await loadPicks(); toast('Confirming your payment…'); await waitForPayment(paid); } catch (e) { /* ignore */ }
  }
  await loadFx();
  route();
  let last = Date.now();
  setInterval(async () => {
    const s = S.picks?.slip;
    const busy = s && s.legs.some((l) => legStatus(l) === 'live');
    if (Date.now() - last < (busy ? 60e3 : 5 * 60e3) || document.hidden) return;
    last = Date.now();
    try { await loadPicks(); if ((location.hash || '#picks') === '#picks') renderPicks(); } catch (e) {}
  }, 15e3);
})();
