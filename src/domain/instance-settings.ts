import type { Kysely, Transaction } from 'kysely';
import type { DB } from '@/db/types';

type Db = Kysely<DB> | Transaction<DB>;

export async function getSetting(db: Db, key: string): Promise<string | undefined> {
  return (await db.selectFrom('instance_settings').select('value').where('key', '=', key).executeTakeFirst())?.value;
}

export async function setSetting(db: Db, key: string, value: string): Promise<void> {
  await db.insertInto('instance_settings').values({ key, value }).onConflict((oc) => oc.column('key').doUpdateSet({ value })).execute();
}
