import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { publishArtifact, updateArtifact, type ContentFileInput } from '@/domain/artifacts';
import { auditGuideShare, DOCS_KEYS } from '@/domain/builtin-docs';
import { SYSTEM, type Actor, type Ctx } from '@/domain/ctx';
import { addEntityMember, createEntity } from '@/domain/entities';
import { getSetting, setSetting } from '@/domain/instance-settings';
import { createProject } from '@/domain/projects';
import { ensureUser } from '@/domain/users';
import { foldPath } from '@/domain/paths';
import { insertIfAbsent } from '@/db/portable';

type Guide = 'user' | 'admin';
const GUIDES: Record<Guide, { project: string; projectKey: string; title: string; guideKey: string }> = {
  user: { project: 'How to use', projectKey: DOCS_KEYS.userProject, title: 'User guide', guideKey: DOCS_KEYS.userGuide },
  admin: { project: 'Admin guide', projectKey: DOCS_KEYS.adminProject, title: 'Admin guide', guideKey: DOCS_KEYS.adminGuide },
};
// Can't sign in: no identity, no password, and `.invalid` is never a verified address.
const SYSTEM_EMAIL = 'docs@artifactgate.invalid';
// Repo-relative download links in docs/user (they work on GitHub) → the app's download route.
const DOWNLOADS: [string, string][] = [
  ['../../cli/ag.mjs', 'ag.mjs'],
  ['../../skills/artifactgate/SKILL.md', 'SKILL.md'],
  ['../../skills/artifactgate', 'artifactgate.skill'], // the folder on GitHub, the package in the app
];

async function mdFiles(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const d of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    if (d.name.startsWith('.')) continue;
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...(await mdFiles(dir, r)));
    else if (d.isFile() && d.name.endsWith('.md')) out.push(r);
  }
  return out;
}

/** The guide's Markdown files (sorted, download links rewritten), or null when the folder is missing. */
export async function readGuide(docsRoot: string, guide: Guide, appUrl: string): Promise<ContentFileInput[] | null> {
  const dir = path.join(docsRoot, guide);
  try {
    if (!(await fs.stat(dir)).isDirectory()) return null;
  } catch {
    return null;
  }
  const names = (await mdFiles(dir)).sort();
  return Promise.all(names.map(async (p) => {
    let content = await fs.readFile(path.join(dir, p), 'utf8');
    for (const [from, file] of DOWNLOADS) content = content.replaceAll(`](${from})`, `](${appUrl}/downloads/${file})`);
    return { path: p, content, encoding: 'utf8' as const };
  }));
}

const sha = (s: string) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');

/**
 * Each step runs once: its result is recorded under `key`, so a crashed first run resumes instead of duplicating.
 * A crash between creating and recording leaves a row nobody points to: `find` picks that row up on the next run.
 */
async function step(ctx: Ctx, key: string, create: () => Promise<string>, find?: () => Promise<string | undefined>): Promise<string> {
  const done = await getSetting(ctx.db, key);
  if (done) return done;
  const id = (await find?.()) ?? (await create());
  await setSetting(ctx.db, key, id);
  return id;
}

const docsSlug = (n: number) => (n === 0 ? 'artifactgate' : n === 1 ? 'artifactgate-docs' : `artifactgate-docs-${n}`);

/**
 * The entity a crashed first run created but didn't record. The run writes the slug it is about to use first
 * (DOCS_KEYS.entityPending), so only that exact entity, created by SYSTEM (created_by null), is adopted: never a
 * customer's entity that happens to be called ArtifactGate.
 */
async function pendingDocsEntity(ctx: Ctx): Promise<string | undefined> {
  const slug = await getSetting(ctx.db, DOCS_KEYS.entityPending);
  if (!slug) return undefined;
  return (await ctx.db.selectFrom('entities').select('id').where('slug', '=', slug).where('created_by', 'is', null).executeTakeFirst())?.id;
}

async function firstRun(ctx: Ctx, files: Record<Guide, ContentFileInput[]>): Promise<void> {
  const systemUser = await step(ctx, DOCS_KEYS.systemUser, async () => (await ensureUser(ctx, SYSTEM, { email: SYSTEM_EMAIL, name: 'ArtifactGate' })).id);
  const entityId = await step(ctx, DOCS_KEYS.entity, async () => {
    for (let n = 0; ; n++) {
      const taken = await ctx.db.selectFrom('entities').select('id').where('slug', '=', docsSlug(n)).executeTakeFirst();
      if (taken) continue;
      await setSetting(ctx.db, DOCS_KEYS.entityPending, docsSlug(n)); // before creating: a crash can be resumed exactly
      return (await createEntity(ctx, SYSTEM, { slug: docsSlug(n), name: 'ArtifactGate' })).id;
    }
  }, () => pendingDocsEntity(ctx));
  const member = await ctx.db.selectFrom('entity_members').select('role').where('entity_id', '=', entityId).where('user_id', '=', systemUser).executeTakeFirst();
  if (!member) await addEntityMember(ctx, SYSTEM, entityId, systemUser, 'admin');

  const actor: Actor = { userId: systemUser };
  for (const guide of ['user', 'admin'] as const) {
    const g = GUIDES[guide];
    const projectId = await step(ctx, g.projectKey, async () => (await createProject(ctx, actor, { entityId, name: g.project })).id,
      async () => (await ctx.db.selectFrom('projects').select('id').where('entity_id', '=', entityId).where('name', '=', g.project)
        .where('created_by', '=', systemUser).orderBy('created_at').executeTakeFirst())?.id);
    await step(ctx, g.guideKey, async () => (await publishArtifact(ctx, actor, {
      entityId, projectId, title: g.title, kind: 'markdown', files: files[guide], message: 'Built-in docs',
    })).artifact.id,
    async () => (await ctx.db.selectFrom('artifacts').select('id').where('project_id', '=', projectId).where('title', '=', g.title)
      // Deleted ones too: a guide an admin deleted after the crash is recorded (and then left alone), never recreated.
      .where('created_by', '=', systemUser).orderBy('created_at').executeTakeFirst())?.id);
  }

  // Everyone who already exists can read the User guide; later users get it from ensureUser.
  const userProject = (await getSetting(ctx.db, DOCS_KEYS.userProject))!;
  await ctx.db.transaction().execute(async (trx) => {
    const users = await trx.selectFrom('users').select('id').where('id', '!=', systemUser).execute();
    const now = new Date().toISOString();
    const added: string[] = [];
    for (const u of users) {
      const shared = await insertIfAbsent(trx, trx.insertInto('share_members')
        .values({ target_type: 'project', target_id: userProject, user_id: u.id, role: 'viewer', source: 'builtin', created_at: now }), ['target_type', 'target_id', 'user_id']);
      if (shared) added.push(u.id);
    }
    await auditGuideShare(ctx, trx, userProject, added);
    await setSetting(trx, DOCS_KEYS.seeded, now);
  });
}

/** Publishes a new version of each live guide whose files differ from the current version. */
async function refresh(ctx: Ctx, files: Record<Guide, ContentFileInput[]>): Promise<Guide[]> {
  const systemUser = await getSetting(ctx.db, DOCS_KEYS.systemUser);
  if (!systemUser) return [];
  // An admin may deactivate the docs user to freeze the guides: then there's nothing to update, quietly.
  const sys = await ctx.db.selectFrom('users').select('status').where('id', '=', systemUser).executeTakeFirst();
  if (sys?.status !== 'active') {
    ctx.log.debug('built-in docs user inactive; guides not refreshed');
    return [];
  }
  const updated: Guide[] = [];
  for (const guide of ['user', 'admin'] as const) {
    const id = await getSetting(ctx.db, GUIDES[guide].guideKey);
    if (!id) continue;
    const art = await ctx.db.selectFrom('artifacts as a').leftJoin('projects as p', 'p.id', 'a.project_id')
      .select(['a.current_version_id', 'p.archived_at']).where('a.id', '=', id).where('a.deleted_at', 'is', null).executeTakeFirst();
    if (!art?.current_version_id || art.archived_at) continue; // deleted, or its project archived, by an admin: leave it alone
    // Compare as path → sha maps (stored paths are folded: foldPath): SQL ORDER BY follows the database collation, which differs from JS sort on Postgres.
    const rows = await ctx.db.selectFrom('version_files').select(['path', 'blob_sha256']).where('version_id', '=', art.current_version_id).execute();
    const current = new Map(rows.map((r) => [r.path, r.blob_sha256]));
    const next = files[guide];
    if (current.size === next.length && next.every((f) => current.get(foldPath(f.path)) === sha(f.content))) continue;
    await updateArtifact(ctx, { userId: systemUser }, { artifactId: id, files: files[guide], message: 'Docs updated' });
    updated.push(guide);
  }
  return updated;
}

/**
 * Publishes docs/user and docs/admin into the built-in "ArtifactGate" entity: "How to use" (every user can read it)
 * and "Admin guide" (no shares: instance admins only). Runs at startup and via `pnpm admin seed-docs`.
 */
export async function seedBuiltinDocs(ctx: Ctx, opts: { docsRoot?: string } = {}): Promise<{ seeded: boolean; updated: Guide[] }> {
  const root = opts.docsRoot ?? path.join(process.cwd(), 'docs');
  const user = await readGuide(root, 'user', ctx.config.appUrl);
  const admin = await readGuide(root, 'admin', ctx.config.appUrl);
  if (!user || !admin) {
    ctx.log.warn({ root }, 'built-in docs not found; skipping');
    return { seeded: false, updated: [] };
  }
  const files = { user, admin };
  if (!(await getSetting(ctx.db, DOCS_KEYS.seeded))) {
    await firstRun(ctx, files);
    return { seeded: true, updated: [] };
  }
  return { seeded: false, updated: await refresh(ctx, files) };
}
