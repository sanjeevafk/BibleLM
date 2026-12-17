import { createClient, type Client } from '@libsql/client';

export type DbQueryResult<T = unknown> = {
  rows: T[];
  rowCount?: number;
};

export type DbBatchStatement = {
  sql: string;
  params?: unknown[];
};

export interface DbPool {
  query<R = unknown>(sql: string, params?: unknown[]): Promise<DbQueryResult<R>>;
  batch<R = unknown>(statements: DbBatchStatement[]): Promise<DbQueryResult<R>[]>;
}

let tursoClientInstance: Client | null = null;
let tursoClientUrl: string | undefined;
let tursoClientToken: string | undefined;
let isDbReadyCached = false;

export function getTursoClient(): Client | null {
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;
  if (!url) {
    tursoClientInstance = null;
    tursoClientUrl = undefined;
    tursoClientToken = undefined;
    isDbReadyCached = false;
    return null;
  }
  if (!tursoClientInstance || tursoClientUrl !== url || tursoClientToken !== authToken) {
    tursoClientInstance = createClient({ url, authToken });
    tursoClientUrl = url;
    tursoClientToken = authToken;
    isDbReadyCached = false;
  }
  return tursoClientInstance;
}

const PG_PLACEHOLDER_RE = /\$\d+/g;

/**
 * Returns the active database pool backed by Turso/libSQL over HTTP.
 * 100% compatible with Cloudflare Workers edge environment.
 */
export function getDbPool(): DbPool | null {
  const client = getTursoClient();
  if (!client) return null;

  return {
    async query<R = unknown>(sql: string, params?: unknown[]): Promise<DbQueryResult<R>> {
      // Convert Postgres $1, $2 placeholders to SQLite ? placeholders if needed
      const sqliteSql = sql.replace(PG_PLACEHOLDER_RE, '?');
      const res = await client.execute({
        sql: sqliteSql,
        args: (params as Array<string | number | boolean | null | Uint8Array>) || [],
      });
      return {
        rows: res.rows as unknown as R[],
        rowCount: res.rows.length,
      };
    },
    async batch<R = unknown>(statements: DbBatchStatement[]): Promise<DbQueryResult<R>[]> {
      if (statements.length === 0) return [];
      const batchArgs = statements.map((stmt) => ({
        sql: stmt.sql.replace(PG_PLACEHOLDER_RE, '?'),
        args: (stmt.params as Array<string | number | boolean | null | Uint8Array>) || [],
      }));
      const results = await client.batch(batchArgs, 'read');
      return results.map((res) => ({
        rows: res.rows as unknown as R[],
        rowCount: res.rows.length,
      }));
    },
  };
}

export async function ensureDbReady(): Promise<void> {
  const client = getTursoClient();
  if (isDbReadyCached || !client) return;
  try {
    await client.execute('SELECT 1');
    isDbReadyCached = true;
  } catch (err) {
    console.warn('[db] Turso ping check warning:', err);
  }
}
