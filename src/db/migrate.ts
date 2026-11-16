import type { Kysely } from 'kysely';
import type { DB } from './types';
import { Migrator, type Migration } from 'kysely/migration';
import * as m0001 from './migrations/0001_core';

// Static list so migrations survive bundling (no filesystem scan).
const migrations: Record<string, Migration> = { '0001_core': m0001 };

export async function migrateToLatest(db: Kysely<DB>): Promise<void> {
  const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } });
  const { error } = await migrator.migrateToLatest();
  if (error) throw error;
}
