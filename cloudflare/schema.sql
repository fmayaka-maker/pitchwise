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
CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS api_budget (
  day TEXT PRIMARY KEY,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS member_tiers (
  email TEXT NOT NULL,
  tier TEXT NOT NULL,
  until TEXT NOT NULL,
  PRIMARY KEY (email, tier)
);
-- Anonymous visitor counts: a random browser id (stored hashed) and the country only. No IPs, no personal data.
CREATE TABLE IF NOT EXISTS visitors (
  vid TEXT PRIMARY KEY,
  first_day TEXT NOT NULL,
  country TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS visit_days (
  day TEXT NOT NULL,
  vid TEXT NOT NULL,
  PRIMARY KEY (day, vid)
);
CREATE TABLE IF NOT EXISTS visit_stats (
  day TEXT NOT NULL,
  country TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  visitors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, country)
);
