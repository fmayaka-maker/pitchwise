# Pitchwise — football prediction web service

A complete web service for daily football predictions with paid Premium access.

- **Real fixtures, predictions and odds** for the Champions League, Premier League, LaLiga, Serie A, Bundesliga and Ligue 1, refreshed automatically from API-Football.
- **Free vs Premium:** free users see the Pick of the Day plus 2 more picks. Every other pick is locked, and its tip is never sent to the browser.
- **Payments:** M-Pesa STK push (Safaricom Daraja) and cards or international payments (Paystack). Premium unlocks automatically once payment is confirmed.
- **Public track record:** every published pick is settled after full time as Won or Lost, with the hit rate and profit shown.
- **Accounts:** email and password, with secure cookies and rate-limited login.
- **One small server:** Node.js and SQLite, with no separate database to run. The design works on phones (installable) and desktops.

## Free website (GitHub Pages)

The `site/` folder is a free edition published on GitHub Pages by `.github/workflows/site.yml`:

- **All markets:** match result, double chance, draw no bet, total goals (1.5/2.5/3.5), both teams to score, team goals and combos — priced by a score model (`scripts/markets.js`) fitted to each match's win chances, with the best price across major bookmakers (1xBet, Bet365, Pinnacle, Betway, Bwin, Unibet, William Hill, Marathonbet, Betano and more, as carried by API-Football; on by default, `ODDS_ENABLED=false` turns it off). Every market is settled from the final score.
- **Win chances:** anchored on bookmaker markets — margin removed (power method for 1X2, proportional for 2-way markets), Pinnacle first, else the median of books — blended 70/30 with the score model.
- **Free safe slip:** 4 games, total odds 3–4 (`SAFE_MIN_ODDS`, `SAFE_MAX_ODDS`), steadiest markets only, the combination with the highest chance that all 4 win.
- **Premium big-odds slip:** 4 games from any market, total odds about 5 (set `SLIP_LEGS` / `SLIP_TARGET_ODDS`). A new slip is made once all 4 games have finished.
- Every 15 minutes `scripts/update.js` checks the slip's games (one API call while they are on) and marks each ✓ or ✗ as soon as it ends. Fixtures and predictions are fully refreshed every 6 hours.
- Without an `API_FOOTBALL_KEY` secret, it keeps showing the saved real fixtures (demo).
- Add your key at **Settings → Secrets and variables → Actions → New repository secret**, named `API_FOOTBALL_KEY`. The site then updates by itself.
- Prices and returns show in Kenyan shillings, US dollars or euros (daily rates from ExchangeRate-API).
- Only the free slip is published with its tips. Premium tips and the private track-record data never reach the public repo or the website.
- Payments need a server: the full service in `src/`, or serverless functions (as on Soko Plus).

## Booking codes

Every slip can show bookmaker booking codes with a Copy button.

- **Free slips:** `data/slip-codes.json` (public).
- **Paid tiers:** `data/premium-codes-gold.json`, `-silver`, `-bronze`, or the repository secrets `SLIP_CODES_GOLD`, `SLIP_CODES_SILVER`, `SLIP_CODES_BRONZE` (secrets keep them out of the public repo). Each file is served only to that tier and higher.
- **Gold picks card:** `data/gold-tips.json` or the `GOLD_TIPS` secret: a hand-picked Gold set with its codes, shown only to Gold.

Format: `{"slips":[{"date":"2026-12-21","kind":"banker","fixtureIds":[123,456],"codes":[{"site":"Betika","code":"ABC123","totalOdds":3.1,"note":"optional"}],"note":"optional"}]}`. An entry shows on the slip with the same date and kind, and only if every listed game is in that slip, so codes never show on a slip that was rebuilt. Codes are made by hand on each bookmaker's site; a game that has started can no longer go in a code.

## Go live with payments (Cloudflare Pages + Paystack)

The GitHub robot publishes the site **and** its payment functions (`functions/`) to Cloudflare Pages, with a D1 database for Premium members. It creates the database and the project by itself on the first run.

GitHub → pitchwise → Settings → Secrets and variables → Actions:

| Secret | Where to get it |
|---|---|
| `API_FOOTBALL_KEY` | dashboard.api-football.com → Account |
| `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens → Create Custom Token: Account · Cloudflare Pages · Edit and Account · D1 · Edit |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare → Account home → ⋯ → Copy account ID |
| `PAYSTACK_SECRET_KEY` | Paystack → Settings → API Keys & Webhooks (`sk_test_…` to test, `sk_live_…` to go live) |

Then Actions → Update and publish website → Run workflow. The site appears at `https://pitchwise.pages.dev`.
In Paystack, set the webhook URL to `https://pitchwise.pages.dev/api/paystack/webhook`.

How payment works: the buyer picks a plan and enters an email → Paystack checkout (M-Pesa, Airtel Money, cards) → back on the site Premium is unlocked on that device (signed cookie). The webhook also confirms it if they close the page. On another device: Account → Restore Premium with email + payment reference. Premium data (`data/premium.json`) is only served to members.

## Run it on your computer (5 minutes)

You need Node.js 20 or newer.

```bash
npm install
cp .env.example .env        # then edit .env
npm start                   # open http://localhost:3000
```

With no `API_FOOTBALL_KEY`, the service runs in **demo mode**. It shows real fixtures saved on 8 Dec 2026. To try Premium without paying, set `DEMO_PAYMENTS=true` and `NODE_ENV=development` (testing only).

## Go live: the accounts you need

| What | Where | Notes |
|---|---|---|
| Football data | api-football.com | Free plan: 100 calls a day, enough for testing (set `REQUEST_DELAY_MS=6500`). For daily production use, a paid plan is needed. |
| M-Pesa | developer.safaricom.co.ke | Create an app, test in sandbox, then apply for Go-Live with your Paybill or Till. |
| Cards / international | paystack.com | A Kenyan business account. Set the webhook URL to `https://YOUR-DOMAIN/api/pay/paystack/webhook`. |
| Hosting | Render, Railway, Fly.io or any VPS | Needs a persistent disk for `data/`. |

Put each key in `.env`, or in your host's environment settings. Never commit `.env`.

## Deploy on Render (example)

1. Push this folder to a private GitHub repository.
2. In Render, create a **Web Service** from the repository.
   - Build command: `npm install`
   - Start command: `npm start`
3. Add a **Disk** mounted at `/var/data`, and set `DATA_DIR=/var/data`.
4. Add the environment variables from `.env.example`. Set `BASE_URL` to your Render or custom domain (https).
5. Point your domain at Render, then set the Paystack webhook URL.

## How predictions work

- Every `REFRESH_MINUTES`, the server fetches upcoming fixtures for each league and API-Football's win probabilities for each game. It also fetches bookmaker odds when `ODDS_ENABLED=true`.
- The pick is the most likely result, published only when its win chance is at least `MIN_CONFIDENCE`.
- The odds shown are the bookmaker's price if available, otherwise fair odds (100 ÷ win %). The app flags a "value edge" when the bookmaker pays more than our fair odds.
- Pick of the Day is the strongest pick in the next 36 hours that still pays at least 1.45.
- Finished games settle stored picks automatically. Picks lock at kick-off, so the record cannot be edited afterwards.

## Changing prices and plans

Edit `config.plans` in `src/config.js`. Prices are in KES.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/picks` | Picks. Locked ones carry no tip unless the user is Premium. |
| GET | `/api/results` | Track record, settled picks and recent scores |
| POST | `/api/auth/register` · `/api/auth/login` · `/api/auth/logout` | Accounts |
| GET | `/api/plans` | Plans and the payment methods that are set up |
| POST | `/api/pay` | `{plan, method: "mpesa"\|"card", phone}` |
| GET | `/api/pay/status/:reference` | Polls until the payment is paid or failed |
| POST | `/api/pay/mpesa/callback/:secret` | Safaricom callback |
| POST | `/api/pay/paystack/webhook` | Paystack webhook (signature checked) |

## Responsible use

The app shows 18+ and responsible-gambling messages on every screen. Before launch, check Kenya's rules for selling betting tips with the Betting Control and Licensing Board, along with the rules of any other country you target. Also check the app-store policies if you wrap the service as an app.
