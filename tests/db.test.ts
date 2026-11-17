import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import { migrateToLatest } from '@/db/migrate';
import type { DB } from '@/db/types';
import { testDb } from './helpers/test-db';

let db: Kysely<DB>;
let cleanup: () => Promise<void>;
beforeEach(async () => ({ db, cleanup } = await testDb()));
afterEach(async () => cleanup());

const now = () => new Date().toISOString();

async function seedArtifact(slug = 'a') {
  await db.insertInto('users').values({ id: 'u1', email: 'u1@x.com', name: 'U1', status: 'active', is_instance_admin: 0, created_at: now() }).onConflict((oc) => oc.doNothing()).execute();
  await db.insertInto('entities').values({ id: 'e1', slug: 'e1', name: 'E1', allow_external_sharing: 1, created_by: 'u1', created_at: now() }).onConflict((oc) => oc.doNothing()).execute();
  await db.insertInto('artifacts').values({ id: `art-${slug}`, entity_id: 'e1', project_id: null, slug, title: 'A', kind: 'html', created_by: 'u1', current_version_id: null, created_at: now(), updated_at: now(), deleted_at: null }).execute();
}

describe('db', () => {
  it('migrates empty db', async () => {
    expect(await db.selectFrom('users').selectAll().execute()).toEqual([]);
  });

  it('migrate is idempotent', async () => {
    await migrateToLatest(db);
    expect(await db.selectFrom('artifacts').selectAll().execute()).toEqual([]);
  });

  it('enforces unique artifacts(entity_id, slug)', async () => {
    await seedArtifact('dup');
    await expect(
      db.insertInto('artifacts').values({ id: 'art-2', entity_id: 'e1', project_id: null, slug: 'dup', title: 'B', kind: 'html', created_by: 'u1', current_version_id: null, created_at: now(), updated_at: now(), deleted_at: null }).execute(),
    ).rejects.toThrow();
  });

  it('enforces foreign key versions.artifact_id', async () => {
    await seedArtifact();
    await expect(
      db.insertInto('versions').values({ id: 'v1', artifact_id: 'missing', number: 1, created_by_user: 'u1', created_by_token: null, message: null, created_at: now() }).execute(),
    ).rejects.toThrow();
  });

  it('roundtrips ISO timestamp text and 0/1 boolean', async () => {
    const at = '2026-11-16T01:02:03.456Z';
    await db.insertInto('users').values({ id: 'u9', email: 'u9@x.com', name: 'N', status: 'active', is_instance_admin: 1, created_at: at }).execute();
    const row = await db.selectFrom('users').selectAll().where('id', '=', 'u9').executeTakeFirstOrThrow();
    expect(row.created_at).toBe(at);
    expect(Number(row.is_instance_admin)).toBe(1);
  });

  it('identities unique(issuer, subject)', async () => {
    await seedArtifact();
    await db.insertInto('identity_providers').values({ id: 'p1', kind: 'oidc', name: 'P', issuer: 'https://i', client_id: 'c', client_secret_enc: 'x', enabled: 1, created_at: now() }).execute();
    const row = (id: string) => ({ id, user_id: 'u1', provider_id: 'p1', issuer: 'https://i', subject: 's', email: 'u1@x.com', created_at: now() });
    await db.insertInto('identities').values(row('i1')).execute();
    await expect(db.insertInto('identities').values(row('i2')).execute()).rejects.toThrow();
  });

  it('sessions token_hash unique', async () => {
    await seedArtifact();
    const row = (id: string) => ({ id, user_id: 'u1', token_hash: 'h', created_at: now(), last_seen_at: now(), expires_at: now() });
    await db.insertInto('sessions').values(row('s1')).execute();
    await expect(db.insertInto('sessions').values(row('s2')).execute()).rejects.toThrow();
  });
});

describe('comments schema', () => {
  it('comments cascade with artifact delete', async () => {
    await seedArtifact('c1');
    await db.insertInto('versions').values({ id: 'v-c1', artifact_id: 'art-c1', number: 1, created_by_user: 'u1', created_by_token: null, message: null, created_at: now() }).execute();
    await db.insertInto('comments').values({
      id: 'cm1', artifact_id: 'art-c1', version_id: 'v-c1', parent_id: null, author_id: 'u1', body: 'hi', anchor: null,
      resolved_at: null, resolved_by: null, edited_at: null, deleted_at: null, created_at: now(),
    }).execute();
    await db.insertInto('comments').values({
      id: 'cm2', artifact_id: 'art-c1', version_id: 'v-c1', parent_id: 'cm1', author_id: 'u1', body: 'reply', anchor: null,
      resolved_at: null, resolved_by: null, edited_at: null, deleted_at: null, created_at: now(),
    }).execute();
    await db.deleteFrom('artifacts').where('id', '=', 'art-c1').execute();
    expect(await db.selectFrom('comments').selectAll().execute()).toEqual([]);
  });
});

describe('tags schema', () => {
  it('unique name_key per entity; links cascade', async () => {
    await seedArtifact('t1');
    const tag = (id: string, entity: string, key: string) => db.insertInto('tags').values({ id, entity_id: entity, name: key, name_key: key, created_by: 'u1', created_at: now() }).execute();
    await tag('tg1', 'e1', 'design');
    await expect(tag('tg2', 'e1', 'design')).rejects.toThrow();
    await db.insertInto('artifact_tags').values({ artifact_id: 'art-t1', tag_id: 'tg1' }).execute();
    await db.deleteFrom('tags').where('id', '=', 'tg1').execute();
    expect(await db.selectFrom('artifact_tags').selectAll().execute()).toEqual([]);
  });
});
