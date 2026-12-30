import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.PAPER_PULSE_DATA ?? join(ROOT, 'data');

export function openDb(path = join(DATA_DIR, 'papers.db')) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 30000;
    CREATE TABLE IF NOT EXISTS papers (
      id INTEGER PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      edition TEXT NOT NULL,
      title TEXT NOT NULL,
      abstract TEXT NOT NULL DEFAULT '',
      keywords TEXT, area TEXT, status TEXT, authors TEXT,
      url TEXT, arxiv TEXT, published TEXT,
      rating REAL, pct REAL, spread REAL, scores TEXT,
      soundness REAL, contribution REAL, presentation REAL,
      citations INTEGER, upvotes INTEGER, stars INTEGER, hf_date TEXT
    );
    CREATE INDEX IF NOT EXISTS papers_edition ON papers(edition);
    CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(body, content='', contentless_delete=1);
    CREATE TABLE IF NOT EXISTS editions (
      id TEXT PRIMARY KEY, venue TEXT, year INTEGER, scope TEXT, total INTEGER, rated INTEGER, metric TEXT, etag TEXT, imported TEXT
    );
    CREATE TABLE IF NOT EXISTS topics (topic TEXT PRIMARY KEY, label TEXT, tagged INTEGER, docs BLOB);
    CREATE TABLE IF NOT EXISTS cache (name TEXT PRIMARY KEY, json TEXT);
    CREATE TABLE IF NOT EXISTS keywords (word TEXT PRIMARY KEY, added TEXT);
    CREATE TABLE IF NOT EXISTS summaries (
      key TEXT PRIMARY KEY, state TEXT NOT NULL, json TEXT, basis TEXT, model TEXT, error TEXT, updated TEXT
    );
    CREATE TABLE IF NOT EXISTS briefs (
      topic TEXT, edition TEXT, state TEXT NOT NULL, json TEXT, model TEXT, error TEXT, updated TEXT, PRIMARY KEY(topic, edition)
    );
    CREATE TABLE IF NOT EXISTS weekly (week TEXT PRIMARY KEY, state TEXT NOT NULL, json TEXT, model TEXT, error TEXT, updated TEXT);
    CREATE TABLE IF NOT EXISTS analyses (key TEXT PRIMARY KEY, state TEXT NOT NULL, json TEXT, model TEXT, error TEXT, updated TEXT);
    CREATE TABLE IF NOT EXISTS reactions (key TEXT, week TEXT, upvotes INTEGER, PRIMARY KEY(key, week));
    CREATE TABLE IF NOT EXISTS arrivals (at TEXT, edition TEXT, what TEXT);
    CREATE TABLE IF NOT EXISTS hidden (key TEXT PRIMARY KEY, at TEXT);
    CREATE TABLE IF NOT EXISTS library (key TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '', saved TEXT);
    CREATE TABLE IF NOT EXISTS ideas (
      id INTEGER PRIMARY KEY, title TEXT, body TEXT, papers TEXT, origin TEXT, created TEXT
    );
  `);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('editions') WHERE name = 'metric'").get()) {
    // 예전 DB: 리뷰 점수가 없던 학회는 인용 수로 다시 계산하도록 새로 받게 한다
    db.exec("ALTER TABLE editions ADD COLUMN metric TEXT; UPDATE editions SET metric = 'review' WHERE rated > 0; UPDATE editions SET etag = NULL WHERE metric IS NULL");
  }
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function getCache(db, name, fallback = null) {
  const row = db.prepare('SELECT json FROM cache WHERE name = ?').get(name);
  return row ? JSON.parse(row.json) : fallback;
}
export function setCache(db, name, value) {
  db.prepare('INSERT INTO cache(name, json) VALUES(?, ?) ON CONFLICT(name) DO UPDATE SET json = excluded.json')
    .run(name, JSON.stringify(value));
}
