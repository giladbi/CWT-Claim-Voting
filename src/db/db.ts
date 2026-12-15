import Database from "better-sqlite3";
import pg from "pg";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type DbClient = "sqlite" | "postgres";

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

/** One async data access interface used by the rest of the code. */
export interface Db {
  client: DbClient;
  get<T = unknown>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = unknown>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface OpenDbOptions {
  client: DbClient;
  /** SQLite file path, or ":memory:". Used when client is sqlite. */
  path?: string;
  /** Postgres connection URL. Used when client is postgres. */
  url?: string;
}

const here = dirname(fileURLToPath(import.meta.url));

// Postgres returns COUNT/SUM (int8) as strings by default; this app treats them as numbers.
pg.types.setTypeParser(20, (value: string) => Number(value));

export async function openDb(options: OpenDbOptions): Promise<Db> {
  if (options.client === "postgres") {
    const url = (options.url ?? "").trim();
    if (!url) throw new Error("Missing Postgres connection URL (DATABASE_URL)");
    const db = postgresDb(url);
    await applySchema(db);
    return db;
  }
  const path = options.path ?? ":memory:";
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const raw = new Database(path);
  raw.pragma("journal_mode = WAL");
  raw.pragma("foreign_keys = ON");
  const db = sqliteDb(raw);
  await applySchema(db);
  return db;
}

export async function applySchema(db: Db): Promise<void> {
  const file = db.client === "postgres" ? "schema.postgres.sql" : "schema.sql";
  const sql = readFileSync(resolve(here, file), "utf8");
  await db.exec(sql);
  await migrateSolanaAddress(db);
}

/** Adds trust_ids.solana_address on databases made before it existed. Idempotent. */
async function migrateSolanaAddress(db: Db): Promise<void> {
  let hasColumn = true;
  try {
    await db.get("SELECT solana_address FROM trust_ids LIMIT 1");
  } catch {
    hasColumn = false;
  }
  if (!hasColumn) await db.exec("ALTER TABLE trust_ids ADD COLUMN solana_address TEXT");
  await db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS trust_ids_solana_address ON trust_ids (solana_address) WHERE solana_address IS NOT NULL",
  );
}

/** Runs fn inside one transaction; a throw rolls back. */
export function inTransaction<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}

export const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

// ---------------------------------------------------------------------------
// SQLite driver
// ---------------------------------------------------------------------------

function sqliteDb(raw: Database.Database): Db {
  const direct: Db = {
    client: "sqlite",
    async get<T = unknown>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      return raw.prepare(sql).get(...params) as T | undefined;
    },
    async all<T = unknown>(sql: string, ...params: unknown[]): Promise<T[]> {
      return raw.prepare(sql).all(...params) as T[];
    },
    async run(sql: string, ...params: unknown[]): Promise<RunResult> {
      const info = raw.prepare(sql).run(...params);
      return { changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) };
    },
    async exec(sql: string): Promise<void> {
      raw.exec(sql);
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
      raw.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(direct);
        raw.exec("COMMIT");
        return result;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
    async close(): Promise<void> {
      raw.close();
    },
  };

  // better-sqlite3 has one connection, so operations run one at a time in order.
  let tail: Promise<void> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  return {
    client: "sqlite",
    get: <T = unknown>(sql: string, ...params: unknown[]) =>
      enqueue(() => direct.get<T>(sql, ...params)),
    all: <T = unknown>(sql: string, ...params: unknown[]) =>
      enqueue(() => direct.all<T>(sql, ...params)),
    run: (sql: string, ...params: unknown[]) => enqueue(() => direct.run(sql, ...params)),
    exec: (sql: string) => enqueue(() => direct.exec(sql)),
    transaction: <T>(fn: (tx: Db) => Promise<T>) => enqueue(() => direct.transaction(fn)),
    close: () => enqueue(() => direct.close()),
  };
}

// ---------------------------------------------------------------------------
// Postgres driver
// ---------------------------------------------------------------------------

/** Tables whose integer primary key is generated by the database. */
const IDENTITY_TABLES = new Set([
  "api_keys",
  "evidence",
  "votes",
  "settlements",
  "score_events",
  "reviews",
  "followed_sources",
]);

/** Rewrites `?` placeholders to `$1, $2...`, leaving quoted text alone. */
export function translatePlaceholders(sql: string): string {
  let out = "";
  let index = 1;
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < sql.length) {
        const c = sql[i]!;
        out += c;
        i += 1;
        if (c === quote) {
          if (sql[i] === quote) {
            out += quote;
            i += 1;
            continue;
          }
          break;
        }
      }
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") {
        out += sql[i]!;
        i += 1;
      }
      continue;
    }
    if (ch === "?") {
      out += `$${index}`;
      index += 1;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** SQLite `COLLATE NOCASE` equality becomes a lower() comparison in Postgres. */
export function translateSql(sql: string): string {
  const nocase = sql.replace(
    /\b([a-z_][a-z0-9_]*)\s*=\s*\?\s+COLLATE\s+NOCASE\b/gi,
    "lower($1) = lower(?)",
  );
  return translatePlaceholders(nocase);
}

/** Identity inserts need RETURNING id to report the new row id like SQLite does. */
export function withReturningId(sql: string): string {
  const match = /^\s*INSERT\s+INTO\s+([a-z_][a-z0-9_]*)/i.exec(sql);
  if (!match) return sql;
  const table = match[1]!.toLowerCase();
  if (!IDENTITY_TABLES.has(table)) return sql;
  if (/\bRETURNING\b/i.test(sql)) return sql;
  return `${sql.replace(/;\s*$/, "")} RETURNING id`;
}

function postgresDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url });

  const fromQueryable = (queryable: pg.Pool | pg.PoolClient, client: DbClient, close: () => Promise<void>): Db => ({
    client,
    async get<T = unknown>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      const res = await queryable.query(translateSql(sql), params);
      return res.rows[0] as T | undefined;
    },
    async all<T = unknown>(sql: string, ...params: unknown[]): Promise<T[]> {
      const res = await queryable.query(translateSql(sql), params);
      return res.rows as T[];
    },
    async run(sql: string, ...params: unknown[]): Promise<RunResult> {
      const text = withReturningId(translateSql(sql));
      const res = await queryable.query(text, params);
      const id = res.rows[0] as { id?: number | string } | undefined;
      return {
        changes: res.rowCount ?? 0,
        lastInsertRowid: id?.id !== undefined ? Number(id.id) : 0,
      };
    },
    async exec(sql: string): Promise<void> {
      await queryable.query(sql);
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
      if (queryable !== pool) return fn(fromQueryable(queryable, client, close));
      const conn = await pool.connect();
      const tx = fromQueryable(conn, "postgres", close);
      try {
        await conn.query("BEGIN");
        const result = await fn(tx);
        await conn.query("COMMIT");
        return result;
      } catch (error) {
        await conn.query("ROLLBACK");
        throw error;
      } finally {
        conn.release();
      }
    },
    close,
  });

  return fromQueryable(pool, "postgres", async () => {
    await pool.end();
  });
}
