import type { Kysely } from 'kysely';
import type { DB } from './types';
import { Migrator, type Migration } from 'kysely/migration';
import * as m0001 from './migrations/0001_core';
import * as m0002 from './migrations/0002_auth';
import * as m0003 from './migrations/0003_comments';
import * as m0004 from './migrations/0004_tags';
import * as m0005 from './migrations/0005_token_permission';
import * as m0006 from './migrations/0006_passwords';
import * as m0007 from './migrations/0007_groups';
import * as m0008 from './migrations/0008_search_index';
import * as m0009 from './migrations/0009_instance_settings';
import * as m0010 from './migrations/0010_feedback_dispatches';
import * as m0011 from './migrations/0011_project_archive';
import * as m0012 from './migrations/0012_service_accounts';
import * as m0013 from './migrations/0013_cli_logins';
import * as m0014 from './migrations/0014_uploads';
import * as m0015 from './migrations/0015_oauth';
import * as m0016 from './migrations/0016_two_factor';
import * as m0017 from './migrations/0017_agent_presence';
import * as m0018 from './migrations/0018_public_links';
import * as m0019 from './migrations/0019_multi_replica';
import * as m0020 from './migrations/0020_artifact_views';
import * as m0021 from './migrations/0021_upload_received';
import * as m0022 from './migrations/0022_prune_indexes';
import * as m0023 from './migrations/0023_blob_deletions';
import * as m0024 from './migrations/0024_watermark_public_link_url';
import * as m0025 from './migrations/0025_folders';

// Static list so migrations survive bundling (no filesystem scan).
const migrations: Record<string, Migration> = { '0001_core': m0001, '0002_auth': m0002, '0003_comments': m0003, '0004_tags': m0004, '0005_token_permission': m0005, '0006_passwords': m0006, '0007_groups': m0007, '0008_search_index': m0008, '0009_instance_settings': m0009, '0010_feedback_dispatches': m0010, '0011_project_archive': m0011, '0012_service_accounts': m0012, '0013_cli_logins': m0013, '0014_uploads': m0014, '0015_oauth': m0015, '0016_two_factor': m0016, '0017_agent_presence': m0017, '0018_public_links': m0018, '0019_multi_replica': m0019, '0020_artifact_views': m0020, '0021_upload_received': m0021, '0022_prune_indexes': m0022, '0023_blob_deletions': m0023, '0024_watermark_public_link_url': m0024, '0025_folders': m0025 };

/**
 * `schema` (Postgres only): where Kysely's bookkeeping tables live. Needed when the connection uses a non-default
 * search_path — Kysely's "does the lock table exist" check otherwise matches the same table in any other schema.
 */
export async function migrateToLatest(db: Kysely<DB>, opts: { schema?: string } = {}): Promise<void> {
  const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations }, ...(opts.schema && { migrationTableSchema: opts.schema }) });
  const { error } = await migrator.migrateToLatest();
  if (error) throw error;
}
