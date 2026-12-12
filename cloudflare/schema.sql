-- Pitchwise Premium (Cloudflare D1). Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS members (
  email TEXT PRIMARY KEY,
  premium_until TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  reference TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  plan TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS payments_email ON payments(email);
