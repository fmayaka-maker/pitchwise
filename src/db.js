const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dir, { recursive: true });
const db = new Database(path.join(dir, 'pitchwise.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  premium_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL,
  reference TEXT UNIQUE NOT NULL,
  plan TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  receipt TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS picks (
  fixture_id INTEGER PRIMARY KEY,
  league TEXT NOT NULL,
  kickoff TEXT NOT NULL,
  home TEXT NOT NULL,
  away TEXT NOT NULL,
  outcome TEXT NOT NULL,
  tip TEXT NOT NULL,
  probability REAL NOT NULL,
  odds REAL NOT NULL,
  result TEXT,
  home_goals INTEGER,
  away_goals INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

module.exports = db;
