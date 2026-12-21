import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Expression, Kysely, RawBuilder, SqlBool } from 'kysely';
import { migrateToLatest } from '@/db/migrate';
import { likeContains, startsWith } from '@/db/portable';
import type { DB } from '@/db/types';
import { testDb } from '../helpers/test-db';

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

describe('password schema', () => {
  it('credentials + tokens cascade with user; token_hash unique; users.email_verified_at nullable', async () => {
    await seedArtifact('pw');
    expect((await db.selectFrom('users').select('email_verified_at').where('id', '=', 'u1').executeTakeFirstOrThrow()).email_verified_at).toBeNull();
    await db.insertInto('password_credentials').values({ user_id: 'u1', hash: 'h', pepper_version: 1, updated_at: now() }).execute();
    const tok = (id: string) => ({ id, user_id: 'u1', purpose: 'reset' as const, token_hash: 'th', expires_at: now(), used_at: null, created_at: now() });
    await db.insertInto('auth_tokens').values(tok('t1')).execute();
    await expect(db.insertInto('auth_tokens').values(tok('t2')).execute()).rejects.toThrow(/unique|duplicate entry/i);
    await db.deleteFrom('artifacts').execute();
    await db.deleteFrom('entities').execute();
    await db.deleteFrom('users').where('id', '=', 'u1').execute();
    expect(await db.selectFrom('password_credentials').selectAll().execute()).toEqual([]);
    expect(await db.selectFrom('auth_tokens').selectAll().execute()).toEqual([]);
  });
});

describe('createDb', () => {
  it('creates the sqlite file folder when missing', async () => {
    const { createDb } = await import('@/db');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mk-')), 'a', 'b');
    const d = createDb({ dialect: 'sqlite', url: `file:${path.join(dir, 'x.db')}` });
    await migrateToLatest(d);
    await d.destroy();
    expect(fs.existsSync(path.join(dir, 'x.db'))).toBe(true);
  });
});

describe('group schema', () => {
  it('grant unique per (scope,target,group); members cascade with grant; grants + domains cascade with entity', async () => {
    await seedArtifact('g1');
    const grant = (id: string) => db.insertInto('group_grants').values({
      id, scope: 'entity', target_id: 'e1', entity_id: 'e1', group_email: 'eng@x.com', role: 'member', created_by: 'u1', created_at: now(),
      last_synced_at: null, last_error: null,
    }).execute();
    await grant('g1');
    await expect(grant('g2')).rejects.toThrow(/unique|duplicate entry/i);
    await db.insertInto('group_grant_members').values({ grant_id: 'g1', subject: 's1', email: 'a@x.com', checked_at: now() }).execute();
    await db.insertInto('entity_domains').values({ entity_id: 'e1', domain: 'x.com', created_by: 'u1', created_at: now() }).execute();
    expect(Number((await db.selectFrom('group_grants').select('failures').executeTakeFirstOrThrow()).failures)).toBe(0);
    await db.deleteFrom('group_grants').where('id', '=', 'g1').execute();
    expect(await db.selectFrom('group_grant_members').selectAll().execute()).toEqual([]);
    await grant('g3');
    await db.deleteFrom('artifacts').execute();
    await db.deleteFrom('entities').execute();
    expect(await db.selectFrom('group_grants').selectAll().execute()).toEqual([]);
    expect(await db.selectFrom('entity_domains').selectAll().execute()).toEqual([]);
  });
});

describe('search schema', () => {
  it('artifact_search cascades when artifact is deleted', async () => {
    await seedArtifact('sr1');
    await db.insertInto('versions').values({ id: 'v-sr1', artifact_id: 'art-sr1', number: 1, created_by_user: 'u1', created_by_token: null, message: null, created_at: now() }).execute();
    await db.insertInto('artifact_search').values({ artifact_id: 'art-sr1', version_id: 'v-sr1', body_text: 'searchable body', updated_at: now() }).execute();
    await db.deleteFrom('artifacts').where('id', '=', 'art-sr1').execute();
    expect(await db.selectFrom('artifact_search').selectAll().execute()).toEqual([]);
  });

  it('startsWith is exact (case, no wildcards); likeContains escapes wildcards', async () => {
    const at = now();
    await db.insertInto('users').values(['MCP: keep', 'mcp: mine', 'MCPx keep', 'group_grant.add', 'groupXgrant.add'].map((name, i) => ({ id: `s${i}`, email: `s${i}@x.com`, name, status: 'active', is_instance_admin: 0, created_at: at }))).execute();
    const pick = async (f: (col: Expression<string>) => RawBuilder<SqlBool>) =>
      (await db.selectFrom('users').select('name').where((eb) => f(eb.ref('name'))).orderBy('name').execute()).map((r) => r.name);
    expect(await pick((c) => startsWith(c, 'MCP: '))).toEqual(['MCP: keep']);
    expect(await pick((c) => startsWith(c, 'group_grant.'))).toEqual(['group_grant.add']);
    expect(await pick((c) => likeContains(c, 'p_g'))).toEqual(['group_grant.add']);
  });
});
