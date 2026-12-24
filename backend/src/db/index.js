const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

let db = null;

function open(file = config.dbFile) {
  if (db) return db;
  db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  return db;
}

function get() {
  if (!db) throw new Error('Database not opened');
  return db;
}

function close() {
  if (db) db.close();
  db = null;
}

/** Applies every migrations/*.sql file not yet recorded in schema_migrations, in filename order. */
function migrate() {
  const d = get();
  d.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`);
  const applied = new Set(d.prepare('SELECT name FROM schema_migrations').all().map((r) => r.name));
  const dir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const ran = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    transaction(() => {
      d.exec(sql);
      d.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(file);
    });
    ran.push(file);
  }
  return ran;
}

let depth = 0;

/**
 * Runs fn inside a transaction (savepoints when nested). node:sqlite is synchronous,
 * so fn must not await — this guarantees no other request interleaves with it.
 */
function transaction(fn) {
  const d = get();
  const sp = `sp_${depth}`;
  if (depth === 0) d.exec('BEGIN IMMEDIATE');
  else d.exec(`SAVEPOINT ${sp}`);
  depth += 1;
  try {
    const result = fn(d);
    if (result && typeof result.then === 'function') {
      throw new Error('transaction() callback must be synchronous');
    }
    depth -= 1;
    if (depth === 0) d.exec('COMMIT');
    else d.exec(`RELEASE ${sp}`);
    return result;
  } catch (err) {
    depth -= 1;
    if (depth === 0) d.exec('ROLLBACK');
    else d.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw err;
  }
}

const parseJson = (value, fallback = null) => {
  if (value === null || value === undefined) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const now = () => new Date().toISOString();

module.exports = { open, get, close, migrate, transaction, parseJson, now };
