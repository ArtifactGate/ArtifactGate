import { effectiveRole, type Role } from '@/domain/access';
import { getArtifact, listVersions, type Artifact, type Version } from '@/domain/artifacts';
import type { Actor, Ctx } from '@/domain/ctx';
import { listPages } from '@/web/pages';
import { entryPath } from '@/domain/paths';
import { fileView, type FileView } from './file-view';
import { contentUrl, mintContentToken } from './token';

export type ViewerData = {
  artifact: Artifact;
  version: Version;
  versions: { number: number; message: string | null; created_at: string; author: string }[];
  breadcrumb: { entity: { slug: string; name: string }; project?: { id: string; slug: string; name: string; archived_at: string | null } };
  frameSrc: string;
  role: Role;
  /** Owner of the artifact and, if it sits in a project, owner of that project too (see moveArtifact). */
  canMove: boolean;
  /** Document files of this version for the Pages menu, entry first. */
  pages: string[];
  /** `file` artifacts: the one file and how it is shown (see src/content/file-view.ts). */
  file?: { name: string; contentType: string; size: number; view: FileView };
};

/** Everything the viewer page needs; mints a content token for this user and version. NotFound when not visible. */
export async function loadViewer(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number }): Promise<ViewerData> {
  const { artifact, version, files } = await getArtifact(ctx, actor, input); // access-checked (viewer+)
  const role = (await effectiveRole(ctx, actor, { type: 'artifact', id: artifact.id }))!;
  const versions = await listVersions(ctx, actor, { artifactId: artifact.id });
  const entity = await ctx.db.selectFrom('entities').select(['slug', 'name']).where('id', '=', artifact.entity_id).executeTakeFirstOrThrow();
  const project = artifact.project_id
    ? await ctx.db.selectFrom('projects').select(['id', 'slug', 'name', 'archived_at']).where('id', '=', artifact.project_id).executeTakeFirstOrThrow()
    : undefined;
  const realProject = (await ctx.db.selectFrom('artifacts').select('project_id').where('id', '=', artifact.id).executeTakeFirstOrThrow()).project_id;
  const canMove = role === 'owner' && (!realProject || (await effectiveRole(ctx, actor, { type: 'project', id: realProject })) === 'owner');
  const token = mintContentToken(ctx.config.appSecret, { versionId: version.id, userId: actor.userId });
  return {
    artifact,
    version,
    versions,
    breadcrumb: { entity, ...(project && { project }) },
    // A file artifact's page in a subfolder opens at its real path, so its relative links resolve.
    frameSrc: contentUrl(ctx.config, { versionId: version.id, token, path: artifact.kind === 'file' && files[0] && fileView(files[0].contentType) === 'inline' ? files[0].path : '' }),
    role,
    canMove,
    ...(artifact.kind === 'file' && files[0] && {
      file: { name: files[0].path.slice(files[0].path.lastIndexOf('/') + 1), contentType: files[0].contentType, size: files[0].size, view: fileView(files[0].contentType) },
    }),
    pages: artifact.kind === 'file' ? [] : listPages(files.map((f) => f.path), entryPath(artifact.kind, [])),
  };
}
