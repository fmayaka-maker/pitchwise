// Premium payments: M-Pesa (Daraja STK push) and Paystack (cards, M-Pesa, international).
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');

const MPESA_BASE = config.mpesa.env === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';

const mpesaReady = () => !!(config.mpesa.consumerKey && config.mpesa.consumerSecret && config.mpesa.shortcode && config.mpesa.passkey && config.mpesa.callbackSecret);
const paystackReady = () => !!config.paystack.secretKey;

function methods() {
  return { mpesa: mpesaReady(), card: paystackReady(), demo: config.demoPayments };
}

// ---- Premium activation (idempotent per payment) ----
const activate = db.transaction((reference, receipt) => {
  const pay = db.prepare('SELECT * FROM payments WHERE reference=?').get(reference);
  if (!pay || pay.status === 'paid') return pay;
  const plan = config.plans[pay.plan];
  const user = db.prepare('SELECT premium_until FROM users WHERE id=?').get(pay.user_id);
  const start = user.premium_until && new Date(user.premium_until) > new Date() ? new Date(user.premium_until) : new Date();
  const until = new Date(start.getTime() + plan.days * 864e5).toISOString();
  db.prepare('UPDATE users SET premium_until=? WHERE id=?').run(until, pay.user_id);
  db.prepare(`UPDATE payments SET status='paid', receipt=?, updated_at=datetime('now') WHERE reference=?`).run(receipt || null, reference);
  return { ...pay, status: 'paid', premiumUntil: until };
});

function markFailed(reference, note) {
  db.prepare(`UPDATE payments SET status='failed', receipt=?, updated_at=datetime('now') WHERE reference=? AND status='pending'`).run(note || null, reference);
}

function createPayment({ userId, provider, reference, plan, amount, currency }) {
  db.prepare('INSERT INTO payments (user_id, provider, reference, plan, amount, currency) VALUES (?,?,?,?,?,?)')
    .run(userId, provider, reference, plan, amount, currency);
}

// ---- M-Pesa Daraja ----
function normalisePhone(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (/^254[17]\d{8}$/.test(d)) return d;
  if (/^0[17]\d{8}$/.test(d)) return '254' + d.slice(1);
  if (/^[17]\d{8}$/.test(d)) return '254' + d;
  return null;
}

async function mpesaToken() {
  const auth = Buffer.from(`${config.mpesa.consumerKey}:${config.mpesa.consumerSecret}`).toString('base64');
  const res = await fetch(`${MPESA_BASE}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${auth}` } });
  if (!res.ok) throw new Error('M-Pesa auth failed: HTTP ' + res.status);
  return (await res.json()).access_token;
}

function timestamp() {
  // Daraja expects Kenyan time, yyyyMMddHHmmss
  const t = new Date(Date.now() + 3 * 3600e3).toISOString();
  return t.slice(0, 19).replace(/[-T:]/g, '');
}

async function startMpesa({ user, planId, phone }) {
  const plan = config.plans[planId];
  const msisdn = normalisePhone(phone);
  if (!msisdn) throw Object.assign(new Error('Enter a valid Safaricom number, e.g. 0712 345 678'), { status: 400 });
  const ts = timestamp();
  const { shortcode, passkey, transactionType, callbackSecret } = config.mpesa;
  const body = {
    BusinessShortCode: shortcode,
    Password: Buffer.from(shortcode + passkey + ts).toString('base64'),
    Timestamp: ts,
    TransactionType: transactionType,
    Amount: plan.kes,
    PartyA: msisdn,
    PartyB: shortcode,
    PhoneNumber: msisdn,
    CallBackURL: `${config.baseUrl}/api/pay/mpesa/callback/${callbackSecret}`,
    AccountReference: 'Pitchwise',
    TransactionDesc: `Pitchwise ${plan.name}`,
  };
  const res = await fetch(`${MPESA_BASE}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await mpesaToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok || json.ResponseCode !== '0') throw new Error(json.errorMessage || json.ResponseDescription || 'M-Pesa request failed');
  createPayment({ userId: user.id, provider: 'mpesa', reference: json.CheckoutRequestID, plan: planId, amount: plan.kes, currency: 'KES' });
  return { reference: json.CheckoutRequestID, message: 'Check your phone and enter your M-Pesa PIN.' };
}

function handleMpesaCallback(secret, body) {
  if (!config.mpesa.callbackSecret || secret !== config.mpesa.callbackSecret) return false;
  const cb = body?.Body?.stkCallback;
  if (!cb) return true;
  const ref = cb.CheckoutRequestID;
  if (cb.ResultCode !== 0) { markFailed(ref, cb.ResultDesc); return true; }
  const items = Object.fromEntries((cb.CallbackMetadata?.Item || []).map((i) => [i.Name, i.Value]));
  const pay = db.prepare('SELECT amount FROM payments WHERE reference=?').get(ref);
  if (pay && Number(items.Amount) >= pay.amount) activate(ref, items.MpesaReceiptNumber);
  else markFailed(ref, 'Amount mismatch');
  return true;
}

// ---- Paystack ----
async function paystack(pathname, opts = {}) {
  const res = await fetch('https://api.paystack.co' + pathname, {
    ...opts,
    headers: { Authorization: `Bearer ${config.paystack.secretKey}`, 'Content-Type': 'application/json' },
  });
  const json = await res.json();
  if (!res.ok || !json.status) throw new Error(json.message || 'Paystack request failed');
  return json.data;
}

async function startPaystack({ user, planId }) {
  const plan = config.plans[planId];
  const reference = 'pw_' + crypto.randomBytes(10).toString('hex');
  const amount = plan.kes * 100; // subunits
  const data = await paystack('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify({
      email: user.email, amount, currency: config.paystack.currency, reference,
      callback_url: `${config.baseUrl}/?paid=${reference}`, metadata: { plan: planId, userId: user.id },
    }),
  });
  createPayment({ userId: user.id, provider: 'paystack', reference, plan: planId, amount, currency: config.paystack.currency });
  return { reference, redirect: data.authorization_url };
}

async function verifyPaystack(reference) {
  const pay = db.prepare('SELECT * FROM payments WHERE reference=? AND provider=?').get(reference, 'paystack');
  if (!pay || pay.status !== 'pending') return pay;
  const data = await paystack('/transaction/verify/' + encodeURIComponent(reference));
  if (data.status === 'success' && data.amount >= pay.amount && data.currency === pay.currency) return activate(reference, String(data.id));
  if (['failed', 'abandoned', 'reversed'].includes(data.status)) markFailed(reference, data.status);
  return db.prepare('SELECT * FROM payments WHERE reference=?').get(reference);
}

function validPaystackSignature(rawBody, signature) {
  if (!config.paystack.secretKey || !signature) return false;
  const hash = crypto.createHmac('sha512', config.paystack.secretKey).update(rawBody).digest('hex');
  return hash.length === signature.length && crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(signature));
}

// ---- Demo (testing only) ----
function startDemo({ user, planId }) {
  const reference = 'demo_' + crypto.randomBytes(8).toString('hex');
  createPayment({ userId: user.id, provider: 'demo', reference, plan: planId, amount: config.plans[planId].kes, currency: 'KES' });
  activate(reference, 'DEMO');
  return { reference, message: 'Demo payment approved — Premium is active.' };
}

function paymentStatus(reference, userId) {
  return db.prepare('SELECT reference, provider, plan, status, created_at FROM payments WHERE reference=? AND user_id=?').get(reference, userId);
}

module.exports = {
  methods, startMpesa, handleMpesaCallback, startPaystack, verifyPaystack, validPaystackSignature, startDemo, paymentStatus, normalisePhone,
};
