'use strict';
/*
 * Camada de banco de dados.
 *  - Sem DATABASE_URL: SQLite embutido no Node (arquivo local em DB_PATH).
 *  - Com DATABASE_URL: PostgreSQL (ex.: banco gratuito do Render, Neon, Supabase).
 * As consultas usam "?" como marcador; no PostgreSQL elas viram $1, $2...
 */
const fs = require('node:fs');
const path = require('node:path');

const SQLITE_SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','teacher')),
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS quizzes (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','closed')),
  code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  published_at TEXT,
  closed_at TEXT
);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text','mc')),
  prompt TEXT NOT NULL,
  points REAL NOT NULL,
  answer_key TEXT NOT NULL DEFAULT '',
  concepts TEXT NOT NULL DEFAULT '[]',
  synonyms TEXT NOT NULL DEFAULT '[]',
  options TEXT NOT NULL DEFAULT '[]',
  correct_index INTEGER
);
CREATE TABLE IF NOT EXISTS participants (
  id INTEGER PRIMARY KEY,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  text_answer TEXT,
  option_index INTEGER,
  max_points REAL NOT NULL,
  auto_score REAL,
  score REAL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','graded')),
  grader TEXT,
  justification TEXT NOT NULL DEFAULT '',
  reviewed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (participant_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_q_quiz ON questions(quiz_id, position);
CREATE INDEX IF NOT EXISTS idx_p_quiz ON participants(quiz_id);
CREATE INDEX IF NOT EXISTS idx_a_part ON answers(participant_id);
`;

const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','teacher')),
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS quizzes (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','closed')),
  code TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  published_at TEXT,
  closed_at TEXT
);
CREATE TABLE IF NOT EXISTS questions (
  id SERIAL PRIMARY KEY,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text','mc')),
  prompt TEXT NOT NULL,
  points DOUBLE PRECISION NOT NULL,
  answer_key TEXT NOT NULL DEFAULT '',
  concepts TEXT NOT NULL DEFAULT '[]',
  synonyms TEXT NOT NULL DEFAULT '[]',
  options TEXT NOT NULL DEFAULT '[]',
  correct_index INTEGER
);
CREATE TABLE IF NOT EXISTS participants (
  id SERIAL PRIMARY KEY,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS answers (
  id SERIAL PRIMARY KEY,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  text_answer TEXT,
  option_index INTEGER,
  max_points DOUBLE PRECISION NOT NULL,
  auto_score DOUBLE PRECISION,
  score DOUBLE PRECISION,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','graded')),
  grader TEXT,
  justification TEXT NOT NULL DEFAULT '',
  reviewed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (participant_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_q_quiz ON questions(quiz_id, position);
CREATE INDEX IF NOT EXISTS idx_p_quiz ON participants(quiz_id);
CREATE INDEX IF NOT EXISTS idx_a_part ON answers(participant_id);
`;

function openSqlite() {
  const { DatabaseSync } = require('node:sqlite');
  const file = process.env.DB_PATH || path.join(__dirname, 'data', 'quiz.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SQLITE_SCHEMA);
  const api = {
    kind: 'sqlite',
    describe: `SQLite (${file})`,
    async get(sql, ...p) { return db.prepare(sql).get(...p); },
    async all(sql, ...p) { return db.prepare(sql).all(...p); },
    async run(sql, ...p) { return db.prepare(sql).run(...p); },
  };
  // Operações SQLite são síncronas: nenhuma outra requisição intercala durante a transação.
  api.tx = async fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = await fn(api); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return api;
}

async function openPg() {
  const pg = require('pg');
  pg.types.setTypeParser(20, v => parseInt(v, 10)); // BIGINT / COUNT(*) → número
  pg.types.setTypeParser(1700, v => parseFloat(v)); // NUMERIC → número
  const url = process.env.DATABASE_URL;
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  const ssl = process.env.PGSSL === '0' ? false : process.env.PGSSL === '1' || host.includes('.') ? { rejectUnauthorized: false } : false;
  const serverless = !!process.env.VERCEL;
  const pool = new pg.Pool({ connectionString: url, ssl, max: serverless ? 3 : 5, idleTimeoutMillis: serverless ? 5000 : 10000 });
  pool.on('error', e => console.error('[banco] conexão ociosa perdida:', e.message));
  if (serverless) {
    // Fecha conexões ociosas antes de a função ser suspensa (evita esgotar o limite do banco).
    try { const f = require('@vercel/functions'); if (f.attachDatabasePool) f.attachDatabasePool(pool); } catch { /* opcional */ }
  }
  const conv = sql => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  const wrap = c => ({
    kind: 'postgres',
    describe: `PostgreSQL (${host})`,
    async get(sql, ...p) { return (await c.query(conv(sql), p)).rows[0]; },
    async all(sql, ...p) { return (await c.query(conv(sql), p)).rows; },
    async run(sql, ...p) { const r = await c.query(conv(sql), p); return { changes: r.rowCount }; },
  });
  const api = wrap(pool);
  api.tx = async fn => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const r = await fn(wrap(client));
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
  };
  try { await pool.query(PG_SCHEMA); }
  catch (e) {
    // Duas instâncias criando as tabelas ao mesmo tempo: a segunda tentativa encontra tudo pronto.
    if (!isUniqueViolation(e)) throw e;
    await pool.query(PG_SCHEMA);
  }
  return api;
}

const isUniqueViolation = e => e && (e.code === '23505' || /UNIQUE constraint failed/i.test(e.message || ''));

async function openDatabase() {
  return process.env.DATABASE_URL ? openPg() : openSqlite();
}

module.exports = { openDatabase, isUniqueViolation };
