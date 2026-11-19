import { effectiveRole, type Role } from '@/domain/access';
import { getArtifact, type Artifact, type Version } from '@/domain/artifacts';
import type { Actor, Ctx } from '@/domain/ctx';
import { listPages } from '@/web/pages';
import { contentUrl, mintContentToken } from './token';

export type ViewerData = {
  artifact: Artifact;
  version: Version;
  versions: { number: number; message: string | null; created_at: string; author: string }[];
  breadcrumb: { entity: { slug: string; name: string }; project?: { id: string; slug: string; name: string } };
  frameSrc: string;
  role: Role;
  /** Owner of the artifact and, if it sits in a project, owner of that project too (see moveArtifact). */
  canMove: boolean;
  /** Document files of this version for the Pages menu, entry first. */
  pages: string[];
};

/** Everything the viewer page needs; mints a content token for this user and version. NotFound when not visible. */
export async function loadViewer(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number }): Promise<ViewerData> {
  const { artifact, version, files } = await getArtifact(ctx, actor, input); // access-checked (viewer+)
  const role = (await effectiveRole(ctx, actor, { type: 'artifact', id: artifact.id }))!;
  const versions = await ctx.db.selectFrom('versions as v').innerJoin('users as u', 'u.id', 'v.created_by_user')
    .select(['v.number', 'v.message', 'v.created_at', 'u.name as author'])
    .where('v.artifact_id', '=', artifact.id).orderBy('v.number', 'desc').execute();
  const entity = await ctx.db.selectFrom('entities').select(['slug', 'name']).where('id', '=', artifact.entity_id).executeTakeFirstOrThrow();
  const project = artifact.project_id
    ? await ctx.db.selectFrom('projects').select(['id', 'slug', 'name']).where('id', '=', artifact.project_id).executeTakeFirstOrThrow()
    : undefined;
  const realProject = (await ctx.db.selectFrom('artifacts').select('project_id').where('id', '=', artifact.id).executeTakeFirstOrThrow()).project_id;
  const canMove = role === 'owner' && (!realProject || (await effectiveRole(ctx, actor, { type: 'project', id: realProject })) === 'owner');
  const token = mintContentToken(ctx.config.appSecret, { versionId: version.id, userId: actor.userId });
  return {
    artifact,
    version,
    versions: versions.map((v) => ({ ...v, number: Number(v.number) })),
    breadcrumb: { entity, ...(project && { project }) },
    frameSrc: contentUrl(ctx.config, { versionId: version.id, token, path: '' }),
    role,
    canMove,
    pages: listPages(files.map((f) => f.path), artifact.kind === 'markdown' ? 'index.md' : 'index.html'),
  };
}
