import crypto from 'node:crypto';
import { sql } from 'kysely';
import { isEntityMember, isInstanceAdmin, requireRole, type Target } from './access';
import { listArtifacts } from './artifacts';
import { inChunks } from '@/db/chunks';
import { isUniqueViolation } from '@/db/errors';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { requireEntityAdmin, resolveEntity } from './entities';
import { Conflict, Forbidden, InvalidInput, NotFound } from './errors';
import { listProjects } from './projects';

const MAX_NAME = 40;
const MAX_TAGS = 20;
const key = (t: { type: string; id: string }) => `${t.type}:${t.id}`;

/** Trim and collapse inner whitespace; `key` is the case-insensitive identity. */
export function normalizeTagName(raw: string): { name: string; key: string } {
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name) throw new InvalidInput('tag names cannot be empty', 'tags');
  if (name.length > MAX_NAME) throw new InvalidInput(`tag names are at most ${MAX_NAME} characters`, 'tags');
  return { name, key: name.toLowerCase() };
}

/** Tag filter: `want` names (any case) must all (default) or any be present in `names`. Empty filter matches. */
export function matchesTags(names: string[], want: string[] | undefined, match: 'all' | 'any' = 'all'): boolean {
  const keyOf = (t: string) => { try { return normalizeTagName(t).key; } catch { return ''; } }; // same normalization as stored names
  const w = [...new Set((want ?? []).map(keyOf).filter(Boolean))];
  if (!w.length) return true;
  const have = new Set(names.map((n) => n.toLowerCase()));
  return match === 'any' ? w.some((t) => have.has(t)) : w.every((t) => have.has(t));
}

/** Pre-flight for publish-with-tags: validates names and refuses new names for non-members, before anything is written. */
export async function assertCanUseTags(ctx: Ctx, actor: Actor, entityId: string, names: string[]): Promise<void> {
  const keys = [...new Set(names.map((n) => normalizeTagName(n).key))];
  if (keys.length > MAX_TAGS) throw new InvalidInput(`at most ${MAX_TAGS} tags`, 'tags');
  if (!keys.length || (await isInstanceAdmin(ctx, actor.userId)) || (await isEntityMember(ctx, actor.userId, entityId))) return;
  // Outsiders may only reuse tags they can already see (listTags); a tag used only elsewhere must look like no tag at all.
  const visible = new Set((await listTags(ctx, actor, entityId)).map((t) => normalizeTagName(t.name).key));
  if (keys.some((k) => !visible.has(k))) throw new Forbidden('only members of this entity can create new tags');
}

async function entityOf(ctx: Ctx, target: Target): Promise<string> {
  const row = target.type === 'project'
    ? await ctx.db.selectFrom('projects').select('entity_id').where('id', '=', target.id).executeTakeFirst()
    : await ctx.db.selectFrom('artifacts').select('entity_id').where('id', '=', target.id).executeTakeFirst();
  if (!row) throw new NotFound(target.type);
  return row.entity_id;
}

/**
 * Replaces the tags on a project or artifact (editor+). Unknown names become new entity tags when the actor is
 * an entity member (or instance admin); external collaborators can only apply tags they can already see.
 */
/**
 * Normalized, de-duplicated tag names (key → display name); throws InvalidInput like setTags would. Callers that
 * publish and then tag check this first, so a bad tag list can't leave a published artifact without its tags.
 */
export function checkTagNames(names: string[]): Map<string, string> {
  const wanted = new Map<string, string>();
  for (const raw of names) {
    const t = normalizeTagName(raw);
    if (!wanted.has(t.key)) wanted.set(t.key, t.name);
  }
  if (wanted.size > MAX_TAGS) throw new InvalidInput(`at most ${MAX_TAGS} tags`, 'tags');
  return wanted;
}

export async function setTags(ctx: Ctx, actor: Actor, input: { target: Target; names: string[] }): Promise<string[]> {
  await requireRole(ctx, actor, input.target, 'editor');
  const entityId = await entityOf(ctx, input.target);
  const wanted = checkTagNames(input.names);

  const existing = wanted.size
    ? await ctx.db.selectFrom('tags').select(['id', 'name', 'name_key']).where('entity_id', '=', entityId).where('name_key', 'in', [...wanted.keys()]).execute()
    : [];
  await assertCanUseTags(ctx, actor, entityId, input.names);
  const missing = [...wanted].filter(([k]) => !existing.some((e) => e.name_key === k));

  const now = new Date().toISOString();
  const table = input.target.type === 'project' ? 'project_tags' : 'artifact_tags';
  const col = input.target.type === 'project' ? 'project_id' : 'artifact_id';
  return ctx.db.transaction().execute(async (trx) => {
    for (const [k, name] of missing) {
      // A concurrent create of the same name wins; we then use its row.
      await trx.insertInto('tags').values({ id: crypto.randomUUID(), entity_id: entityId, name, name_key: k, created_by: actor.userId, created_at: now })
        .onConflict((oc) => oc.columns(['entity_id', 'name_key']).doNothing()).execute();
    }
    const tags = wanted.size
      ? await trx.selectFrom('tags').select(['id', 'name']).where('entity_id', '=', entityId).where('name_key', 'in', [...wanted.keys()]).execute()
      : [];
    await trx.deleteFrom(table).where(col, '=', input.target.id).execute();
    if (tags.length) {
      // A concurrent setTags on the same target may have inserted the same links after our delete.
      await trx.insertInto(table).values(tags.map((t) => ({ [col]: input.target.id, tag_id: t.id }) as never))
        .onConflict((oc) => oc.doNothing()).execute();
    }
    await recordAudit(ctx, { actor, action: 'tags.set', targetType: input.target.type, targetId: input.target.id, entityId, metadata: { tags: tags.map((t) => t.name) } }, trx);
    return tags.map((t) => t.name).sort((a, b) => a.localeCompare(b));
  });
}

/** Tag names per target, keyed `${type}:${id}`. No access check: pass only targets the caller may see. */
export async function tagsFor(ctx: Ctx, targets: Target[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const add = (k: string, name: string) => out.set(k, [...(out.get(k) ?? []), name]);
  const projects = targets.filter((t) => t.type === 'project').map((t) => t.id);
  const artifacts = targets.filter((t) => t.type === 'artifact').map((t) => t.id);
  for (const r of await inChunks(projects, (chunk) => ctx.db.selectFrom('project_tags as pt').innerJoin('tags as t', 't.id', 'pt.tag_id')
    .select(['pt.project_id', 't.name']).where('pt.project_id', 'in', chunk).execute())) add(key({ type: 'project', id: r.project_id }), r.name);
  for (const r of await inChunks(artifacts, (chunk) => ctx.db.selectFrom('artifact_tags as at').innerJoin('tags as t', 't.id', 'at.tag_id')
    .select(['at.artifact_id', 't.name']).where('at.artifact_id', 'in', chunk).execute())) add(key({ type: 'artifact', id: r.artifact_id }), r.name);
  for (const [k, v] of out) out.set(k, v.sort((a, b) => a.localeCompare(b)));
  return out;
}

/** Entity tags with usage counts over what the actor can see; tags with nothing visible are left out unless `includeUnused` (admin screens). */
export async function listTags(ctx: Ctx, actor: Actor, entityId: string, opts: { includeUnused?: boolean } = {}): Promise<{ id: string; name: string; projectCount: number; artifactCount: number }[]> {
  const slug = (await ctx.db.selectFrom('entities').select('slug').where('id', '=', entityId).executeTakeFirst())?.slug;
  if (!slug) throw new NotFound('entity');
  await resolveEntity(ctx, actor, slug); // NotFound when the actor has no relation to the entity
  const projectIds = (await listProjects(ctx, actor, entityId)).map((p) => p.id);
  const artifactIds = (await listArtifacts(ctx, actor, { entityId })).map((a) => a.id);
  const tags = await ctx.db.selectFrom('tags').select(['id', 'name']).where('entity_id', '=', entityId).execute();
  const count = async (table: 'project_tags' | 'artifact_tags', col: 'project_id' | 'artifact_id', ids: string[]) => {
    const m = new Map<string, number>();
    const rows = await inChunks(ids, (chunk) => ctx.db.selectFrom(table).select(['tag_id', sql<number>`count(*)`.as('n')]).where(col, 'in', chunk).groupBy('tag_id').execute());
    for (const r of rows) m.set(r.tag_id, (m.get(r.tag_id) ?? 0) + Number(r.n)); // a tag can appear in several chunks
    return m;
  };
  const pc = await count('project_tags', 'project_id', projectIds);
  const ac = await count('artifact_tags', 'artifact_id', artifactIds);
  return tags
    .map((t) => ({ id: t.id, name: t.name, projectCount: pc.get(t.id) ?? 0, artifactCount: ac.get(t.id) ?? 0 }))
    .filter((t) => opts.includeUnused || t.projectCount + t.artifactCount > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function adminTag(ctx: Ctx, actor: Actor, tagId: string) {
  const tag = await ctx.db.selectFrom('tags').selectAll().where('id', '=', tagId).executeTakeFirst();
  if (!tag) throw new NotFound('tag');
  await requireEntityAdmin(ctx, actor, tag.entity_id);
  return tag;
}

export async function renameTag(ctx: Ctx, actor: Actor, input: { tagId: string; name: string }): Promise<void> {
  const tag = await adminTag(ctx, actor, input.tagId);
  const { name, key: k } = normalizeTagName(input.name);
  const clash = await ctx.db.selectFrom('tags').select('id').where('entity_id', '=', tag.entity_id).where('name_key', '=', k).where('id', '!=', tag.id).executeTakeFirst();
  if (clash) throw new Conflict(`a tag named “${name}” already exists; merge instead`);
  try {
    await ctx.db.transaction().execute(async (trx) => {
      await trx.updateTable('tags').set({ name, name_key: k }).where('id', '=', tag.id).execute();
      await recordAudit(ctx, { actor, action: 'tag.renamed', targetType: 'tag', targetId: tag.id, entityId: tag.entity_id, metadata: { from: tag.name, to: name } }, trx);
    });
  } catch (e) {
    // A concurrent rename to the same name committed first (the check above passed for both).
    if (isUniqueViolation(e)) throw new Conflict(`a tag named “${name}” already exists; merge instead`);
    throw e;
  }
}

/** Moves every use of `fromId` onto `intoId` (same entity), then deletes `fromId`. */
export async function mergeTags(ctx: Ctx, actor: Actor, input: { fromId: string; intoId: string }): Promise<void> {
  const from = await adminTag(ctx, actor, input.fromId);
  const into = await ctx.db.selectFrom('tags').selectAll().where('id', '=', input.intoId).executeTakeFirst();
  if (!into || into.entity_id !== from.entity_id || into.id === from.id) throw new InvalidInput('merge target must be another tag in the same entity', 'intoId');
  await ctx.db.transaction().execute(async (trx) => {
    for (const [table, col] of [['project_tags', 'project_id'], ['artifact_tags', 'artifact_id']] as const) {
      const ids = (await trx.selectFrom(table).select(col).where('tag_id', '=', from.id).execute()).map((r) => (r as Record<string, string>)[col]);
      for (const id of ids) {
        await trx.insertInto(table).values({ [col]: id, tag_id: into.id } as never)
          .onConflict((oc) => oc.columns([col, 'tag_id'] as never).doNothing()).execute();
      }
    }
    await trx.deleteFrom('tags').where('id', '=', from.id).execute(); // links cascade
    await recordAudit(ctx, { actor, action: 'tag.merged', targetType: 'tag', targetId: into.id, entityId: from.entity_id, metadata: { from: from.name, into: into.name } }, trx);
  });
}

export async function deleteTag(ctx: Ctx, actor: Actor, tagId: string): Promise<void> {
  const tag = await adminTag(ctx, actor, tagId);
  await ctx.db.transaction().execute(async (trx) => {
    await trx.deleteFrom('tags').where('id', '=', tag.id).execute();
    await recordAudit(ctx, { actor, action: 'tag.deleted', targetType: 'tag', targetId: tag.id, entityId: tag.entity_id, metadata: { name: tag.name } }, trx);
  });
}

/** What a tag editor needs: names to suggest (only tags in use on things the actor can see) and whether new names are allowed. */
export async function tagEditorData(ctx: Ctx, actor: Actor, entityId: string): Promise<{ suggestions: string[]; canCreate: boolean }> {
  const suggestions = (await listTags(ctx, actor, entityId)).map((t) => t.name);
  const canCreate = (await isInstanceAdmin(ctx, actor.userId)) || !!(await isEntityMember(ctx, actor.userId, entityId));
  return { suggestions, canCreate };
}

