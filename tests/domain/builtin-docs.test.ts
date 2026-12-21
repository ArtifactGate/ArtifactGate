import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Ctx, Actor } from '@/domain/ctx';
import { SYSTEM } from '@/domain/ctx';
import { deleteArtifact, getArtifact, readArtifactFile } from '@/domain/artifacts';
import { createEntity } from '@/domain/entities';
import { getSetting, setSetting } from '@/domain/instance-settings';
import { listProjects } from '@/domain/projects';
import { omniSearch } from '@/domain/search';
import { ensureUser } from '@/domain/users';
import { readGuide, seedBuiltinDocs } from '@/jobs/builtin-docs';
import { admitLogin } from '@/auth/admission';
import { testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let root: string;

async function writeDocs(dir: string, userIndex = '# User guide\n\nSee [CLI](cli.md) and [download](../../cli/ag.mjs).\n') {
  await fs.mkdir(path.join(dir, 'user'), { recursive: true });
  await fs.mkdir(path.join(dir, 'admin'), { recursive: true });
  await fs.writeFile(path.join(dir, 'user', 'index.md'), userIndex);
  await fs.writeFile(path.join(dir, 'user', 'cli.md'), '# CLI\n');
  await fs.writeFile(path.join(dir, 'admin', 'index.md'), '# Admin guide\n\nRotate the zanzibarpepper carefully.\n');
}

beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-docs-'));
  await writeDocs(root);
});
afterEach(async () => {
  await cleanup();
  await fs.rm(root, { recursive: true, force: true });
});

const ids = async () => ({
  userGuide: (await getSetting(ctx.db, 'docs.user_guide'))!,
  adminGuide: (await getSetting(ctx.db, 'docs.admin_guide'))!,
  entity: (await getSetting(ctx.db, 'docs.entity'))!,
});
const user = async (email: string, instanceAdmin = false): Promise<Actor> => ({ userId: (await ensureUser(ctx, SYSTEM, { email, instanceAdmin })).id });
const text = async (actor: Actor, artifactId: string, p: string) =>
  new TextDecoder().decode((await readArtifactFile(ctx, actor, { artifactId, path: p })).bytes);

describe('seedBuiltinDocs', () => {
  it('seeds a fresh instance with no users', async () => {
    expect(await seedBuiltinDocs(ctx, { docsRoot: root })).toEqual({ seeded: true, updated: [] });
    const { userGuide, entity } = await ids();
    const e = await ctx.db.selectFrom('entities').select(['slug', 'name']).where('id', '=', entity).executeTakeFirstOrThrow();
    expect(e).toEqual({ slug: 'artifactgate', name: 'ArtifactGate' });
    const projects = await ctx.db.selectFrom('projects').select(['slug', 'name']).where('entity_id', '=', entity).orderBy('slug').execute();
    expect(projects).toEqual([{ slug: 'admin-guide', name: 'Admin guide' }, { slug: 'how-to-use', name: 'How to use' }]);

    const admin = await user('root@example.com', true);
    const got = await getArtifact(ctx, admin, { artifactId: userGuide });
    expect(got.artifact.title).toBe('User guide');
    expect(got.files.map((f) => f.path).sort()).toEqual(['cli.md', 'index.md']);
    const index = await text(admin, userGuide, 'index.md');
    expect(index).toContain('](http://localhost:3000/downloads/ag.mjs)');
    expect(index).toContain('](cli.md)');
  });

  it('gives existing and new users the User guide, never the Admin guide', async () => {
    const before = await user('before@example.com');
    await seedBuiltinDocs(ctx, { docsRoot: root });
    const after = await user('after@example.com');
    const admin = await user('root@example.com', true);
    const { userGuide, adminGuide, entity } = await ids();

    for (const u of [before, after]) {
      expect((await getArtifact(ctx, u, { artifactId: userGuide })).artifact.title).toBe('User guide');
      await expect(getArtifact(ctx, u, { artifactId: adminGuide })).rejects.toThrow(/not found/);
      expect((await listProjects(ctx, u, entity)).map((p) => p.slug)).toEqual(['how-to-use']);
      expect(await omniSearch(ctx, u, { q: 'zanzibarpepper' })).toEqual([]);
    }
    expect((await getArtifact(ctx, admin, { artifactId: adminGuide })).artifact.title).toBe('Admin guide');
  });

  it('publishes a new version only when the files or APP_URL change', async () => {
    await seedBuiltinDocs(ctx, { docsRoot: root });
    const admin = await user('root@example.com', true);
    const { userGuide, adminGuide } = await ids();
    expect(await seedBuiltinDocs(ctx, { docsRoot: root })).toEqual({ seeded: false, updated: [] });

    await fs.writeFile(path.join(root, 'user', 'cli.md'), '# CLI v2\n');
    expect((await seedBuiltinDocs(ctx, { docsRoot: root })).updated).toEqual(['user']);
    const v2 = await getArtifact(ctx, admin, { artifactId: userGuide });
    expect(v2.version.number).toBe(2);
    expect(v2.version.message).toBe('Docs updated');

    ctx.config = { ...ctx.config, appUrl: 'https://ag.example.com' };
    expect((await seedBuiltinDocs(ctx, { docsRoot: root })).updated).toEqual(['user']); // the Admin guide has no download links
    expect(await seedBuiltinDocs(ctx, { docsRoot: root })).toEqual({ seeded: false, updated: [] });
    expect(await text(admin, userGuide, 'index.md')).toContain('](https://ag.example.com/downloads/ag.mjs)');
    expect((await getArtifact(ctx, admin, { artifactId: adminGuide })).version.number).toBe(1);
  });

  it('leaves a guide in an archived project alone instead of failing the refresh', async () => {
    await seedBuiltinDocs(ctx, { docsRoot: root });
    const admin = await user('root@example.com', true);
    const { userGuide } = await ids();
    const { project_id } = await ctx.db.selectFrom('artifacts').select('project_id').where('id', '=', userGuide).executeTakeFirstOrThrow();
    const { setProjectArchived } = await import('@/domain/projects');
    await setProjectArchived(ctx, admin, { projectId: project_id!, archived: true });
    await fs.writeFile(path.join(root, 'user', 'cli.md'), '# changed while archived\n');
    await fs.writeFile(path.join(root, 'admin', 'index.md'), '# Admin v2\n');
    expect(await seedBuiltinDocs(ctx, { docsRoot: root })).toEqual({ seeded: false, updated: ['admin'] });
  });

  it('never recreates or updates a deleted guide, and stops sharing it', async () => {
    await seedBuiltinDocs(ctx, { docsRoot: root });
    const admin = await user('root@example.com', true);
    const { userGuide } = await ids();
    await deleteArtifact(ctx, admin, userGuide);
    await fs.writeFile(path.join(root, 'user', 'cli.md'), '# changed\n');
    expect(await seedBuiltinDocs(ctx, { docsRoot: root })).toEqual({ seeded: false, updated: [] });
    expect(await ctx.db.selectFrom('artifacts').select('id').where('title', '=', 'User guide').execute()).toHaveLength(1);

    const late = await user('late@example.com');
    const shares = await ctx.db.selectFrom('share_members').select('target_id').where('user_id', '=', late.userId).execute();
    expect(shares).toEqual([]);
  });

  it('refuses any sign-in as the system user, even with a "verified" email', async () => {
    await seedBuiltinDocs(ctx, { docsRoot: root });
    await ctx.db.insertInto('identity_providers').values({ id: 'idp1', kind: 'oidc', name: 'x', issuer: 'https://idp.example.com/', client_id: 'c', client_secret_enc: 'x', enabled: 1, created_at: new Date().toISOString() }).execute();
    const r = await admitLogin(ctx, { idpId: 'idp1', claims: { iss: 'https://idp.example.com/', sub: 'attacker', email: 'docs@artifactgate.invalid', emailVerified: true } });
    expect(r).toEqual({ refused: 'link_required' });
    expect(await ctx.db.selectFrom('identities').select('id').execute()).toEqual([]);
  });

  it('sees no change on a rerun whatever the file names (SQL and JS sort orders differ)', async () => {
    for (const n of ['Zeta.md', 'a-b.md', 'ab.md', 'B.md']) await fs.writeFile(path.join(root, 'user', n), `# ${n}\n`);
    await seedBuiltinDocs(ctx, { docsRoot: root });
    expect(await seedBuiltinDocs(ctx, { docsRoot: root })).toEqual({ seeded: false, updated: [] });
  });

  it('uses another slug when artifactgate is taken', async () => {
    await createEntity(ctx, SYSTEM, { slug: 'artifactgate', name: 'Someone else' });
    await seedBuiltinDocs(ctx, { docsRoot: root });
    const e = await ctx.db.selectFrom('entities').select('slug').where('id', '=', (await ids()).entity).executeTakeFirstOrThrow();
    expect(e.slug).toBe('artifactgate-docs');
  });

  it('resumes a partial first run without a second entity', async () => {
    const sys = await ensureUser(ctx, SYSTEM, { email: 'docs@artifactgate.invalid', name: 'ArtifactGate' });
    const { id } = await createEntity(ctx, SYSTEM, { slug: 'artifactgate', name: 'ArtifactGate' });
    await setSetting(ctx.db, 'docs.system_user', sys.id);
    await setSetting(ctx.db, 'docs.entity', id);
    expect((await seedBuiltinDocs(ctx, { docsRoot: root })).seeded).toBe(true);
    expect(await ctx.db.selectFrom('entities').select('id').execute()).toHaveLength(1);
    expect(await getSetting(ctx.db, 'docs.seeded')).toBeDefined();
  });

  it('a crash after creating the entity (or project) but before recording it reuses those rows, no orphan', async () => {
    const sys = await ensureUser(ctx, SYSTEM, { email: 'docs@artifactgate.invalid', name: 'ArtifactGate' });
    await setSetting(ctx.db, 'docs.system_user', sys.id);
    await setSetting(ctx.db, 'docs.entity_pending', 'artifactgate'); // the run notes the slug first…
    await createEntity(ctx, SYSTEM, { slug: 'artifactgate', name: 'ArtifactGate' }); // …creates it, then crashes before recording
    expect((await seedBuiltinDocs(ctx, { docsRoot: root })).seeded).toBe(true);
    expect(await ctx.db.selectFrom('entities').select('slug').execute()).toEqual([{ slug: 'artifactgate' }]);
    expect(await ctx.db.selectFrom('projects').select('id').execute()).toHaveLength(2);
  });

  it('never adopts a real entity called ArtifactGate, even an empty one created before the docs run', async () => {
    await createEntity(ctx, SYSTEM, { slug: 'artifactgate', name: 'ArtifactGate' }); // e.g. `pnpm admin create-entity`, members to come
    await seedBuiltinDocs(ctx, { docsRoot: root });
    expect((await ctx.db.selectFrom('entities').select('slug').orderBy('slug').execute()).map((e) => e.slug)).toEqual(['artifactgate', 'artifactgate-docs']);
    const real = await ctx.db.selectFrom('entities').select('id').where('slug', '=', 'artifactgate').executeTakeFirstOrThrow();
    expect(await ctx.db.selectFrom('projects').select('id').where('entity_id', '=', real.id).execute()).toEqual([]);
    expect(await ctx.db.selectFrom('entity_members').select('user_id').where('entity_id', '=', real.id).execute()).toEqual([]);
  });

  it('a guide published before a crash and deleted before the restart is recorded, not recreated', async () => {
    await seedBuiltinDocs(ctx, { docsRoot: root });
    const guide = (await getSetting(ctx.db, 'docs.user_guide'))!;
    // Simulate: crash after publishing (step not recorded), then an admin deleted the guide.
    await ctx.db.deleteFrom('instance_settings').where('key', 'in', ['docs.user_guide', 'docs.seeded']).execute();
    await ctx.db.updateTable('artifacts').set({ deleted_at: new Date().toISOString() }).where('id', '=', guide).execute();
    await seedBuiltinDocs(ctx, { docsRoot: root });
    expect(await getSetting(ctx.db, 'docs.user_guide')).toBe(guide);
    expect(await ctx.db.selectFrom('artifacts').select('id').where('title', '=', 'User guide').execute()).toHaveLength(1);
  });

  it('audits the built-in shares: existing users at first run, then each new user', async () => {
    await user('a@x.com');
    await seedBuiltinDocs(ctx, { docsRoot: root });
    await user('b@x.com');
    const ev = await ctx.db.selectFrom('audit_events').select(['metadata']).where('action', '=', 'share.builtin').orderBy('at').execute();
    expect(ev.map((e) => JSON.parse(e.metadata ?? '{}').users)).toEqual([1, 1]);
  });

  it('a deactivated docs user freezes the guides quietly; its entity keeps it as last admin', async () => {
    await seedBuiltinDocs(ctx, { docsRoot: root });
    const sys = (await getSetting(ctx.db, 'docs.system_user'))!;
    const entityId = (await getSetting(ctx.db, 'docs.entity'))!;
    const { removeEntityMember } = await import('@/domain/entities');
    const admin = await user('root@x.com', true);
    await expect(removeEntityMember(ctx, admin, entityId, sys)).rejects.toThrow(/last entity admin/);
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', sys).execute();
    await fs.appendFile(path.join(root, 'user', 'index.md'), '\nchanged\n');
    const error = vi.spyOn(ctx.log, 'error');
    expect(await seedBuiltinDocs(ctx, { docsRoot: root })).toEqual({ seeded: false, updated: [] });
    expect(error).not.toHaveBeenCalled();
  });

  it('does nothing without a docs folder', async () => {
    expect(await seedBuiltinDocs(ctx, { docsRoot: path.join(root, 'nope') })).toEqual({ seeded: false, updated: [] });
    expect(await ctx.db.selectFrom('instance_settings').select('key').execute()).toEqual([]);
  });
});

describe('the real User guide', () => {
  it('links every download to the app, the skill package included', async () => {
    const files = (await readGuide(path.resolve(__dirname, '..', '..', 'docs'), 'user', 'https://ag.example.com'))!;
    const all = files.map((f) => f.content as string).join('\n');
    for (const file of ['ag.mjs', 'SKILL.md', 'artifactgate.skill']) expect(all).toContain(`](https://ag.example.com/downloads/${file})`);
    expect(all).not.toMatch(/\]\(\.\.\/\.\.\//); // no repo-relative link survives
  });
});
