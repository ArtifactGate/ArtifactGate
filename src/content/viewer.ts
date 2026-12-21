import { effectiveRole, type Role } from '@/domain/access';
import { visibleFolderPath, type FolderCrumb } from '@/domain/folders';
import { moveDestinations, type MoveDestination } from '@/domain/move-targets';
import { getArtifact, listVersions, type Artifact, type Version } from '@/domain/artifacts';
import type { Actor, Ctx } from '@/domain/ctx';
import { listPages, pageTitle, type PageTitles } from '@/web/viewer/pages';
import { entryPath } from '@/domain/paths';
import { watermarkText } from '@/web/viewer/watermark';
import { fileView, type FileView } from './file-view';
import { contentUrl, mintContentToken } from './token';

export type ViewerData = {
  artifact: Artifact;
  version: Version;
  versions: { number: number; message: string | null; created_at: string; author: string }[];
  /** Only places the viewer can see: `folders` is the visible tail of the artifact's folder path (absent when none). */
  breadcrumb: { entity: { slug: string; name: string }; project?: { id: string; slug: string; name: string; archived_at: string | null }; folders?: FolderCrumb[] };
  frameSrc: string;
  role: Role;
  /** The viewer may move it somewhere (see moveArtifact); `moveTo` lists where, null when nowhere. */
  canMove: boolean;
  moveTo: { current: string; options: MoveDestination[] } | null;
  /** Document files of this version for the Pages menu, entry first. */
  pages: string[];
  /** Their first headings, for menu labels (missing = no heading). */
  pageTitles: PageTitles;
  /** `file` artifacts: the one file and how it is shown (see src/content/file-view.ts). */
  file?: { name: string; contentType: string; size: number; view: FileView };
  /** The entity watermarks its artifacts: who is viewing ("Name · email"), drawn over the frame. Null when off. */
  watermark: string | null;
};

// Versions are immutable, so a version's titles never change: a small in-process cache (bounded, oldest out).
const titleCache = new Map<string, PageTitles>();
const MAX_TITLE_PAGES = 200;
const TITLE_BYTES = 64 * 1024;

async function pageTitles(ctx: Ctx, versionId: string, pages: string[], files: { path: string; sha256: string }[]): Promise<PageTitles> {
  const hit = titleCache.get(versionId);
  if (hit) return hit;
  const out: PageTitles = {};
  if (pages.length > 1) { // one page: no menu to label
    const todo = pages.slice(0, MAX_TITLE_PAGES);
    const worker = async () => {
      for (let p = todo.shift(); p !== undefined; p = todo.shift()) {
        try {
          const f = files.find((x) => x.path === p);
          const bytes = f ? await ctx.blobs.get(f.sha256) : null;
          const t = bytes ? pageTitle(p, new TextDecoder().decode(bytes.subarray(0, TITLE_BYTES))) : null;
          if (t) out[p] = t;
        } catch (e) {
          ctx.log.warn({ err: e instanceof Error ? e.message : String(e), page: p }, 'page title skipped'); // the file name stays the label
        }
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker)); // 8 reads at a time (S3: parallel GETs)
  }
  if (titleCache.size >= 500) titleCache.delete(titleCache.keys().next().value!);
  titleCache.set(versionId, out);
  return out;
}

/** Everything the viewer page needs; mints a content token for this user and version. NotFound when not visible. */
export async function loadViewer(ctx: Ctx, actor: Actor, input: { artifactId: string; version?: number }): Promise<ViewerData> {
  const { artifact, version, files } = await getArtifact(ctx, actor, input); // access-checked (viewer+)
  const role = (await effectiveRole(ctx, actor, { type: 'artifact', id: artifact.id }))!;
  const versions = await listVersions(ctx, actor, { artifactId: artifact.id });
  const { watermark: marked, ...entity } = await ctx.db.selectFrom('entities').select(['slug', 'name', 'watermark']).where('id', '=', artifact.entity_id).executeTakeFirstOrThrow();
  // Always the signed-in viewer from the actor, never from input.
  const viewer = Number(marked) === 1 ? await ctx.db.selectFrom('users').select(['name', 'email']).where('id', '=', actor.userId).executeTakeFirst() : undefined;
  const project = artifact.project_id
    ? await ctx.db.selectFrom('projects').select(['id', 'slug', 'name', 'archived_at']).where('id', '=', artifact.project_id).executeTakeFirstOrThrow()
    : undefined;
  const folders = await visibleFolderPath(ctx, actor, artifact.folder_id);
  const moveTo = await moveDestinations(ctx, actor, artifact.id);
  const token = mintContentToken(ctx.config.appSecret, { versionId: version.id, userId: actor.userId });
  const pages = artifact.kind === 'file' ? [] : listPages(files.map((f) => f.path), entryPath(artifact.kind, []));
  return {
    artifact,
    version,
    versions,
    breadcrumb: { entity, ...(project && { project }), ...(folders.length && { folders }) },
    // A file artifact's page in a subfolder opens at its real path, so its relative links resolve.
    frameSrc: contentUrl(ctx.config, { versionId: version.id, token, path: artifact.kind === 'file' && files[0] && fileView(files[0].contentType) === 'inline' ? files[0].path : '' }),
    role,
    canMove: moveTo !== null,
    moveTo,
    ...(artifact.kind === 'file' && files[0] && {
      file: { name: files[0].path.slice(files[0].path.lastIndexOf('/') + 1), contentType: files[0].contentType, size: files[0].size, view: fileView(files[0].contentType) },
    }),
    pages,
    pageTitles: await pageTitles(ctx, version.id, pages, files),
    watermark: viewer ? watermarkText(viewer) : null,
  };
}
