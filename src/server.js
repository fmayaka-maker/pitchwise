const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('./config');
const db = require('./db');
const predictions = require('./predictions');
const payments = require('./payments');

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: {
  directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"],
  },
} }));

// Paystack webhook needs the raw body for signature checks — register before express.json()
app.post('/api/pay/paystack/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!payments.validPaystackSignature(req.body, req.get('x-paystack-signature'))) return res.sendStatus(401);
  res.sendStatus(200);
  try {
    const event = JSON.parse(req.body.toString('utf8'));
    if (event.event === 'charge.success') await payments.verifyPaystack(event.data.reference);
  } catch (e) { console.error('[paystack webhook]', e.message); }
});

app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
app.use((req, res, next) => { req.body ??= {}; next(); });

// ---- Auth ----
const COOKIE = 'pw_session';
const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: config.baseUrl.startsWith('https'), maxAge: 30 * 864e5 };

function currentUser(req) {
  try {
    const { uid } = jwt.verify(req.cookies[COOKIE] || '', config.jwtSecret);
    return db.prepare('SELECT id, email, premium_until FROM users WHERE id=?').get(uid) || null;
  } catch { return null; }
}
const isPremium = (u) => !!(u && u.premium_until && new Date(u.premium_until) > new Date());
const publicUser = (u) => u && { email: u.email, premium: isPremium(u), premiumUntil: u.premium_until };

function requireUser(req, res, next) {
  req.user = currentUser(req);
  if (!req.user) return res.status(401).json({ error: 'Please log in first.' });
  next();
}

const authLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 30, standardHeaders: true, legacyHeaders: false });

app.post('/api/auth/register', authLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return res.status(409).json({ error: 'That email already has an account. Log in instead.' });
  const info = db.prepare('INSERT INTO users (email, password_hash) VALUES (?, ?)').run(email, bcrypt.hashSync(password, 10));
  res.cookie(COOKIE, jwt.sign({ uid: info.lastInsertRowid }, config.jwtSecret, { expiresIn: '30d' }), cookieOpts);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid)) });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash)) return res.status(401).json({ error: 'Wrong email or password.' });
  res.cookie(COOKIE, jwt.sign({ uid: u.id }, config.jwtSecret, { expiresIn: '30d' }), cookieOpts);
  res.json({ user: publicUser(u) });
});

app.post('/api/auth/logout', (req, res) => { res.clearCookie(COOKIE); res.json({ ok: true }); });
app.get('/api/me', (req, res) => res.json({ user: publicUser(currentUser(req)) }));

// ---- Predictions ----
app.get('/api/picks', (req, res) => {
  const user = currentUser(req);
  res.json({ ...predictions.getPicks({ premium: isPremium(user) }), user: publicUser(user) });
});
app.get('/api/results', (req, res) => res.json(predictions.getResults()));

// ---- Payments ----
app.get('/api/plans', (req, res) => res.json({ plans: Object.values(config.plans), methods: payments.methods() }));

const payLimiter = rateLimit({ windowMs: 10 * 60e3, limit: 10, standardHeaders: true, legacyHeaders: false });
app.post('/api/pay', payLimiter, requireUser, async (req, res) => {
  const { plan, method, phone } = req.body;
  if (!config.plans[plan]) return res.status(400).json({ error: 'Choose a plan.' });
  const m = payments.methods();
  try {
    if (method === 'mpesa' && m.mpesa) return res.json(await payments.startMpesa({ user: req.user, planId: plan, phone }));
    if (method === 'card' && m.card) return res.json(await payments.startPaystack({ user: req.user, planId: plan }));
    if (m.demo) return res.json(payments.startDemo({ user: req.user, planId: plan }));
    res.status(503).json({ error: 'This payment method is not set up yet.' });
  } catch (e) {
    console.error('[pay]', e.message);
    res.status(e.status || 502).json({ error: e.status ? e.message : 'Payment could not be started. Please try again.' });
  }
});

app.get('/api/pay/status/:ref', requireUser, async (req, res) => {
  let p = payments.paymentStatus(req.params.ref, req.user.id);
  if (!p) return res.status(404).json({ error: 'Payment not found.' });
  if (p.provider === 'paystack' && p.status === 'pending') {
    try { await payments.verifyPaystack(p.reference); } catch (e) { /* retry later */ }
    p = payments.paymentStatus(req.params.ref, req.user.id);
  }
  res.json({ payment: p, user: publicUser(currentUser(req)) });
});

app.post('/api/pay/mpesa/callback/:secret', (req, res) => {
  const ok = payments.handleMpesaCallback(req.params.secret, req.body);
  res.status(ok ? 200 : 404).json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

// ---- Web app ----
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));

app.listen(config.port, () => {
  console.log(`Pitchwise running on ${config.baseUrl} (port ${config.port})`);
  console.log(config.demoMode ? 'DEMO MODE: no API_FOOTBALL_KEY set — showing saved fixtures.' : 'LIVE MODE: API-Football');
  console.log('Payments:', JSON.stringify(payments.methods()));
  predictions.start();
});
