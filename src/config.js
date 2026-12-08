require('dotenv').config({ quiet: true });

const env = (k, d = '') => (process.env[k] ?? d).trim();

const config = {
  port: Number(env('PORT', '3000')),
  baseUrl: env('BASE_URL', 'http://localhost:3000').replace(/\/$/, ''),
  jwtSecret: env('JWT_SECRET', 'change-me-in-production'),
  timezone: env('TIMEZONE', 'Africa/Nairobi'),
  freePicks: Number(env('FREE_PICKS', '3')),
  daysAhead: Number(env('DAYS_AHEAD', '6')),
  refreshMinutes: Number(env('REFRESH_MINUTES', '60')),

  // API-Football (api-sports.io) — fixtures, predictions, odds, results
  apiFootballKey: env('API_FOOTBALL_KEY'),
  oddsBookmakerId: env('ODDS_BOOKMAKER_ID', '8'), // 8 = Bet365 in API-Football
  oddsEnabled: env('ODDS_ENABLED', 'true') === 'true',

  // Safaricom M-Pesa Daraja (STK push)
  mpesa: {
    env: env('MPESA_ENV', 'sandbox'), // sandbox | production
    consumerKey: env('MPESA_CONSUMER_KEY'),
    consumerSecret: env('MPESA_CONSUMER_SECRET'),
    shortcode: env('MPESA_SHORTCODE'),
    passkey: env('MPESA_PASSKEY'),
    transactionType: env('MPESA_TRANSACTION_TYPE', 'CustomerPayBillOnline'),
    callbackSecret: env('MPESA_CALLBACK_SECRET'),
  },

  // Paystack — cards (Visa/Mastercard), also M-Pesa & international
  paystack: {
    secretKey: env('PAYSTACK_SECRET_KEY'),
    currency: env('PAYSTACK_CURRENCY', 'KES'),
  },

  // Testing only: activates Premium without real payment. NEVER enable in production.
  demoPayments: env('DEMO_PAYMENTS', 'false') === 'true',
};

// Leagues covered: API-Football league ids
config.leagues = [
  { id: 2, name: 'Champions League' },
  { id: 39, name: 'Premier League' },
  { id: 140, name: 'LaLiga' },
  { id: 135, name: 'Serie A' },
  { id: 78, name: 'Bundesliga' },
  { id: 61, name: 'Ligue 1' },
];

// Premium plans — prices in KES (edit freely)
config.plans = {
  week: { id: 'week', name: 'Weekly', days: 7, kes: 299, usd: 2.3 },
  month: { id: 'month', name: 'Monthly', days: 30, kes: 999, usd: 7.7 },
  year: { id: 'year', name: 'Season (12 months)', days: 365, kes: 7499, usd: 58 },
};

config.demoMode = !config.apiFootballKey;

if (process.env.NODE_ENV === 'production' && config.jwtSecret === 'change-me-in-production') {
  throw new Error('Set JWT_SECRET in production');
}
if (process.env.NODE_ENV === 'production' && config.demoPayments) {
  throw new Error('DEMO_PAYMENTS must be false in production');
}

module.exports = config;
