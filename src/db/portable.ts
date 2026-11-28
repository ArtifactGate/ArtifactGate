import { MysqlAdapter, sql, type DeleteResult, type Expression, type RawBuilder, type SqlBool, type InsertQueryBuilder, type InsertResult, type Kysely, type Transaction, type UpdateResult } from 'kysely';
import type { DB } from './types';
import { isUniqueViolation } from './errors';

type Db = Kysely<DB> | Transaction<DB>;

export const isMysql = (db: Db): boolean => db.getExecutor().adapter instanceof MysqlAdapter;

/**
 * Inserts the row unless one with the same key exists; true = inserted. Portable replacement for
 * `onConflict(...).doNothing().returning(...)`: MySQL has no RETURNING, and its upsert can't report whether it
 * inserted. On MySQL a duplicate-key error ends only that statement (not the transaction), so it is caught there;
 * Postgres would abort the whole transaction, so it keeps `on conflict do nothing` and reads the row count.
 * `query` is the insert without any onConflict.
 */
export async function insertIfAbsent<T extends keyof DB & string>(
  db: Db, query: InsertQueryBuilder<DB, T, InsertResult>, conflict: readonly string[],
): Promise<boolean> {
  if (isMysql(db)) {
    try {
      await query.execute();
      return true;
    } catch (e) {
      if (isUniqueViolation(e)) return false;
      throw e;
    }
  }
  const r = await query.onConflict((oc) => oc.columns(conflict as never).doNothing()).executeTakeFirst();
  return Number(r.numInsertedOrUpdatedRows ?? 0) > 0;
}

/**
 * Portable `update … where <conditions> returning …` / `delete … returning …` for a single-use claim (a code burned,
 * a challenge counted): read the row, then write with the same conditions on its key. The write re-checks them, so
 * of two racing callers exactly one sees 1 row changed and gets the row; the other gets undefined.
 */
export async function claimRow<R>(read: () => Promise<R | undefined>, write: (row: R) => Promise<UpdateResult | DeleteResult>): Promise<R | undefined> {
  const row = await read();
  if (!row) return undefined;
  const r = await write(row);
  const n = 'numUpdatedRows' in r ? r.numUpdatedRows : r.numDeletedRows;
  return Number(n) === 1 ? row : undefined;
}

/**
 * `lower(col) like '%term%'` with `%`, `_` and the escape char taken literally, the same on every dialect. The escape
 * character is `!`: a backslash would need writing differently on MySQL (where '\\' in a literal is an escape) than
 * on Postgres and SQLite (where it isn't). `term` should already be lower case.
 */
export function likeContains(col: Expression<string | null>, term: string): RawBuilder<SqlBool> {
  return sql<SqlBool>`lower(${col}) like ${`%${term.replace(/[!%_]/g, '!$&')}%`} escape '!'`;
}

/**
 * `col` starts with `prefix`, exactly (no wildcards, same case), on every dialect: `substr(col, 1, n) = prefix`.
 * Not `like 'prefix%'`: `_` in a prefix would match any character, and SQLite's LIKE ignores ASCII case.
 */
export function startsWith(col: Expression<string | null>, prefix: string): RawBuilder<SqlBool> {
  return sql<SqlBool>`substr(${col}, 1, ${sql.lit([...prefix].length)}) = ${prefix}`;
}
