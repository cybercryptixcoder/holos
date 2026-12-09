// Tables are created on first use, so a fresh D1 database needs no manual migration step.
// The same SQL lives in migrations/0001_init.sql for reference.
import { HttpError } from './http.js';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ai_day (day TEXT PRIMARY KEY, spent_micro INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS ai_client (day TEXT NOT NULL, client TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, client))`,
  `CREATE TABLE IF NOT EXISTS ai_minute (bucket TEXT NOT NULL, client TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bucket, client))`,
  `CREATE TABLE IF NOT EXISTS vaults (id TEXT PRIMARY KEY, auth_hash TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_seen TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS items (vault_id TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, blob TEXT, deleted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (vault_id, id))`,
  `CREATE INDEX IF NOT EXISTS items_seq ON items (vault_id, seq)`,
  `CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, token_hash TEXT NOT NULL, name TEXT NOT NULL, perms TEXT NOT NULL, snapshot TEXT, snapshot_at TEXT, created_at TEXT NOT NULL, last_used_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS connections_vault ON connections (vault_id)`,
  `CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, connection_id TEXT NOT NULL, blob BLOB NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS inbox_vault ON inbox (vault_id)`,
];

let ready = null;

export async function db(env) {
  if (!env.DB) throw new HttpError(503, 'no_database', 'This site has no database configured yet.');
  if (!ready) {
    ready = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => {
      ready = null;
      throw e;
    });
  }
  await ready;
  return env.DB;
}

export const SCHEMA_SQL = SCHEMA.join(';\n') + ';\n';
