import type { Metadata } from 'next';
import type { Actor, Ctx } from '@/domain/ctx';
import { getArtifact } from '@/domain/artifacts';
import { resolveEntity } from '@/domain/entities';
import { artifactIdBySlug, projectIdBySlug } from '@/domain/locate';
import { folderIdBySlug, getFolder } from '@/domain/folders';
import { getProject } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { currentActor, optionalUser } from '@/web/session';

/** Tab title from an access-checked load; signed out or no access → default title (names never leak). */
async function titleFor(load: (ctx: Ctx, actor: Actor) => Promise<string>): Promise<Metadata> {
  const user = await optionalUser();
  if (!user) return {};
  try {
    return { title: await load(await getCtx(), currentActor(user)) };
  } catch {
    return {};
  }
}

export const entityTitle = (entity: string, prefix = '') =>
  titleFor(async (ctx, a) => prefix + (await resolveEntity(ctx, a, entity)).name);
export const projectTitle = (entity: string, project: string, prefix = '') =>
  titleFor(async (ctx, a) => prefix + (await getProject(ctx, a, await projectIdBySlug(ctx, entity, project))).name);
export const artifactTitle = (entity: string, artifact: string, prefix = '') =>
  titleFor(async (ctx, a) => prefix + (await getArtifact(ctx, a, { artifactId: await artifactIdBySlug(ctx, entity, artifact) })).artifact.title);
export const folderTitle = (entity: string, folder: string, prefix = '') =>
  titleFor(async (ctx, a) => prefix + (await getFolder(ctx, a, await folderIdBySlug(ctx, entity, folder))).name);
