import type { Transaction } from 'kysely';
import type { DB } from './types';

/**
 * Row lock on both dialects: a no-op UPDATE takes a row lock on Postgres (held until the transaction ends) and a
 * write lock on SQLite (which serializes writers anyway). Use before a read-then-write check ("last admin", "last
 * owner") so two concurrent transactions can't both pass it under READ COMMITTED.
 */
export async function lockRow(trx: Transaction<DB>, table: 'entities' | 'projects' | 'folders' | 'artifacts' | 'users', id: string): Promise<void> {
  await trx.updateTable(table).set((eb) => ({ id: eb.ref('id') })).where('id', '=', id).execute();
}
