import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import type { Kysely } from 'kysely';
import type { DB } from '@/db/types';
import type { Ctx } from '@/domain/ctx';
import type { Config } from '@/config';
import { openBlobStore } from '@/storage';
import { testDb } from './test-db';

const now = () => new Date().toISOString();

export async function testCtx(over: Partial<Config> = {}): Promise<{ ctx: Ctx; cleanup: () => Promise<void>; blobDir: string }> {
  const { db, cleanup, dialect, url: dbUrl } = await testDb();
  const blobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-blobs-'));
  const config: Config = {
    appUrl: 'http://localhost:3000', contentDomain: 'content.localhost', appSecret: 'x'.repeat(32),
    db: { dialect, url: dbUrl }, storage: { driver: 'local', path: blobDir },
    maxUploadBytes: 26214400, auditRetentionDays: 365, bcryptRounds: 4, groupSyncIntervalMin: 15, password: { pepper: 'p'.repeat(32), version: 1 }, rateLimitStore: (process.env.TEST_RATE_LIMIT_STORE as 'memory' | 'database') ?? 'memory', ...over,
  };
  const ctx: Ctx = { db, blobs: openBlobStore(config.storage), config, log: pino({ level: 'silent' }) };
  return { ctx, blobDir, cleanup: async () => { await cleanup(); fs.rmSync(blobDir, { recursive: true, force: true }); } };
}

export const seed = (db: Kysely<DB>) => ({
  user: (id: string, o: { admin?: boolean; status?: 'active' | 'deactivated' } = {}) =>
    db.insertInto('users').values({ id, email: `${id}@x.com`, name: id, status: o.status ?? 'active', is_instance_admin: o.admin ? 1 : 0, created_at: now() }).execute(),
  entity: (id: string, createdBy: string) =>
    db.insertInto('entities').values({ id, slug: id, name: id, allow_external_sharing: 1, created_by: createdBy, created_at: now() }).execute(),
  member: (entityId: string, userId: string, role: 'admin' | 'member' = 'member') =>
    db.insertInto('entity_members').values({ entity_id: entityId, user_id: userId, role, source: 'direct', created_at: now() }).execute(),
  project: (id: string, entityId: string, createdBy: string) =>
    db.insertInto('projects').values({ id, entity_id: entityId, slug: id, name: id, created_by: createdBy, created_at: now() }).execute(),
  artifact: (id: string, entityId: string, projectId: string | null, createdBy: string) =>
    db.insertInto('artifacts').values({ id, entity_id: entityId, project_id: projectId, slug: id, title: id, kind: 'html', created_by: createdBy, current_version_id: null, created_at: now(), updated_at: now(), deleted_at: null }).execute(),
  folder: (id: string, entityId: string, projectId: string, parentId: string | null, createdBy: string) =>
    db.insertInto('folders').values({ id, entity_id: entityId, project_id: projectId, parent_id: parentId, slug: id, name: id, created_by: createdBy, created_at: now(), deleted_at: null, deleted_with: null }).execute(),
  file: (artifactId: string, folderId: string | null) => db.updateTable('artifacts').set({ folder_id: folderId }).where('id', '=', artifactId).execute(),
  share: (type: 'project' | 'folder' | 'artifact', targetId: string, userId: string, role: 'viewer' | 'commenter' | 'editor' | 'owner') =>
    db.insertInto('share_members').values({ target_type: type, target_id: targetId, user_id: userId, role, source: 'direct', created_at: now() }).execute(),
});
