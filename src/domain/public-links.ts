import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from '@/crypto';
import { roleAtLeast, requireRole } from './access';
import { recordAudit } from './audit';
import type { Actor, Ctx } from './ctx';
import { requireEntityAdmin } from './entities';
import { Forbidden } from './errors';

/**
 * Public read-only links: anyone with the link sees the artifact's latest version, without signing in.
 * - Off by default: an entity admin allows them per entity (`entities.allow_public_links`); turning that off deletes
 *   the entity's links (they don't come back if it is turned on again).
 * - Owners of an artifact create its link (a new one replaces the old) or remove it; both audited.
 * - The token is looked up by its hash; it is also kept encrypted (`token_enc`, APP_SECRET, purpose `public-link`) so
 *   editors and owners can copy the link again. Links made before that (or after an APP_SECRET change) have no
 *   readable copy: they keep working, the dialog asks for a new link to copy.
 * - What a link shows is decided per request (`publicLinkTarget`, `publicContentAllowed`): live link, entity still
 *   allows, artifact not deleted, the current version only. Nothing else (no comments, versions, names of the entity
 *   or project, people) is reachable through it.
 */
const PREFIX = 'agp_';
const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const TOKEN = /^agp_[A-Za-z0-9_-]{43}$/;

export const publicLinkUrl = (ctx: Ctx, token: string) => `${ctx.config.appUrl}/pub/${token}`;

async function entityOf(ctx: Ctx, artifactId: string) {
  return ctx.db.selectFrom('artifacts as a').innerJoin('entities as e', 'e.id', 'a.entity_id')
    .select(['a.entity_id', 'e.allow_public_links']).where('a.id', '=', artifactId).executeTakeFirstOrThrow();
}

export type PublicLinkState = {
  allowed: boolean;
  /** Owners: may create, replace and remove the link. Editors only see and copy it. */
  canManage: boolean;
  /** `url` is null when the token can't be shown (made before links were kept, or APP_SECRET changed). */
  link: { createdAt: string; createdBy: string; url: string | null } | null;
};

function readableUrl(ctx: Ctx, enc: string | null): string | null {
  if (!enc) return null;
  try {
    return publicLinkUrl(ctx, decryptSecret(ctx.config.appSecret, enc, 'public-link'));
  } catch {
    return null; // APP_SECRET changed: the link still works by its hash, only the copy is lost
  }
}

/** For the share dialog (editors and owners): is public sharing possible here, and the live link's URL. */
export async function publicLinkState(ctx: Ctx, actor: Actor, artifactId: string): Promise<PublicLinkState> {
  const role = await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'editor');
  const e = await entityOf(ctx, artifactId);
  const link = await ctx.db.selectFrom('public_links as l').innerJoin('users as u', 'u.id', 'l.created_by')
    .select(['l.created_at', 'l.token_enc', 'u.name']).where('l.artifact_id', '=', artifactId).executeTakeFirst();
  return {
    allowed: Number(e.allow_public_links) === 1,
    canManage: roleAtLeast(role, 'owner'),
    link: link ? { createdAt: link.created_at, createdBy: link.name, url: readableUrl(ctx, link.token_enc) } : null,
  };
}

/** Creates the artifact's public link, replacing any earlier one (its URL stops working). Returns the new URL. */
export async function createPublicLink(ctx: Ctx, actor: Actor, artifactId: string): Promise<{ url: string }> {
  await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'owner');
  if (actor.tokenScope === 'read') throw new Forbidden('this token is read-only');
  const e = await entityOf(ctx, artifactId);
  if (Number(e.allow_public_links) !== 1) throw new Forbidden('public links are turned off for this entity (an entity admin can allow them in its settings)');
  const token = `${PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  await ctx.db.transaction().execute(async (trx) => {
    const old = await trx.deleteFrom('public_links').where('artifact_id', '=', artifactId).executeTakeFirst();
    await trx.insertInto('public_links').values({
      id: crypto.randomUUID(), artifact_id: artifactId, token_hash: hash(token), token_enc: encryptSecret(ctx.config.appSecret, token, 'public-link'), created_by: actor.userId, created_at: new Date().toISOString(),
    }).execute();
    await recordAudit(ctx, { actor, action: 'artifact.public_link_created', targetType: 'artifact', targetId: artifactId, entityId: e.entity_id, metadata: { replaced: Number(old.numDeletedRows) > 0 } }, trx);
  });
  return { url: publicLinkUrl(ctx, token) };
}

export async function removePublicLink(ctx: Ctx, actor: Actor, artifactId: string): Promise<void> {
  await requireRole(ctx, actor, { type: 'artifact', id: artifactId }, 'owner');
  if (actor.tokenScope === 'read') throw new Forbidden('this token is read-only');
  const e = await entityOf(ctx, artifactId);
  await ctx.db.transaction().execute(async (trx) => {
    const r = await trx.deleteFrom('public_links').where('artifact_id', '=', artifactId).executeTakeFirst();
    if (Number(r.numDeletedRows)) await recordAudit(ctx, { actor, action: 'artifact.public_link_removed', targetType: 'artifact', targetId: artifactId, entityId: e.entity_id }, trx);
  });
}

/** Entity admins: allow or forbid public links. Forbidding deletes every link in the entity (in the same transaction). */
export async function setPublicLinksAllowed(ctx: Ctx, actor: Actor, entityId: string, allowed: boolean): Promise<void> {
  await requireEntityAdmin(ctx, actor, entityId);
  const cur = await ctx.db.selectFrom('entities').select('allow_public_links').where('id', '=', entityId).executeTakeFirstOrThrow();
  if ((Number(cur.allow_public_links) === 1) === allowed) return;
  await ctx.db.transaction().execute(async (trx) => {
    await trx.updateTable('entities').set({ allow_public_links: allowed ? 1 : 0 }).where('id', '=', entityId).execute();
    let removed = 0;
    if (!allowed) {
      const ids = (await trx.selectFrom('public_links as l').innerJoin('artifacts as a', 'a.id', 'l.artifact_id').select('l.id').where('a.entity_id', '=', entityId).execute()).map((r) => r.id);
      if (ids.length) removed = Number((await trx.deleteFrom('public_links').where('id', 'in', ids).executeTakeFirst()).numDeletedRows);
    }
    await recordAudit(ctx, { actor, action: 'entity.public_links_set', targetType: 'entity', targetId: entityId, entityId, metadata: { allowed, removedLinks: removed } }, trx);
  });
}

/**
 * What a public link shows right now, or null (bad token, link removed, entity forbids, artifact deleted). No actor:
 * the link itself is the permission.
 */
export async function publicLinkTarget(ctx: Ctx, token: string): Promise<{ linkId: string; artifactId: string; title: string; kind: 'html' | 'markdown' | 'file'; versionId: string } | null> {
  if (typeof token !== 'string' || !TOKEN.test(token)) return null;
  const row = await ctx.db.selectFrom('public_links as l').innerJoin('artifacts as a', 'a.id', 'l.artifact_id').innerJoin('entities as e', 'e.id', 'a.entity_id')
    .select(['l.id', 'a.id as artifact_id', 'a.title', 'a.kind', 'a.current_version_id', 'a.deleted_at', 'e.allow_public_links'])
    .where('l.token_hash', '=', hash(token)).executeTakeFirst();
  if (!row || row.deleted_at || Number(row.allow_public_links) !== 1 || !row.current_version_id) return null;
  return { linkId: row.id, artifactId: row.artifact_id, title: row.title, kind: row.kind, versionId: row.current_version_id };
}

/** The content principal a public page's frame uses (see src/content/serve.ts). */
export const PUBLIC_PRINCIPAL = 'pub:';

/** Content host check for a public principal: the link is live and this is its artifact's current version. */
export async function publicContentAllowed(ctx: Ctx, linkId: string, versionId: string): Promise<boolean> {
  const row = await ctx.db.selectFrom('public_links as l').innerJoin('artifacts as a', 'a.id', 'l.artifact_id').innerJoin('entities as e', 'e.id', 'a.entity_id')
    .select(['a.current_version_id', 'a.deleted_at', 'e.allow_public_links']).where('l.id', '=', linkId).executeTakeFirst();
  return !!row && !row.deleted_at && Number(row.allow_public_links) === 1 && row.current_version_id === versionId;
}
