import { redirect } from 'next/navigation';
import { DomainError, InvalidInput } from '@/domain/errors';
import { limitsFor } from '@/ops/rate-limit';
import { parseDestination } from '@/domain/move-targets';
import { deleteArtifact, moveArtifact, restoreArtifact, restoreVersion, type Version } from '@/domain/artifacts';
import { addComment, deleteComment, editComment, replyComment, resolveThreads, setResolved, type Anchor } from '@/domain/comments';
import { cancelDispatch, enqueueDispatch } from '@/domain/dispatch';
import { createProject, renameProject, setProjectArchived } from '@/domain/projects';
import { createFolder, deleteFolder, renameFolder, restoreFolder } from '@/domain/folders';
import { deleteTag, mergeTags, renameTag, setTags } from '@/domain/tags';
import { safeReturnTo } from '@/auth/oidc';
import { resolveArtifactLink } from '@/domain/links';
import { getCtx } from '@/runtime';
import { currentActor, requireUser } from '../session';
import { str, optional, req, target, run, type ActionState, type Core } from './shared';

// ── Links between artifacts ─────────────────────────────────────────────────

/** Read-only: where a link clicked inside an artifact points (sibling artifact in its project). Args are untrusted. */
export async function openArtifactLink(artifactId: unknown, href: unknown): Promise<{ url?: string; error?: string }> {
  'use server';
  const ctx = await getCtx();
  const user = await requireUser();
  const link = String(href ?? '').slice(0, 512);
  try {
    return { url: await resolveArtifactLink(ctx, currentActor(user), { artifactId: String(artifactId ?? ''), href: link }) };
  } catch (e) {
    // Fixed text: the href comes from artifact content and must not put its words into the app's UI.
    if (e instanceof DomainError) return { error: 'That link doesn’t lead to an artifact in this project.' };
    ctx.log.error({ err: JSON.stringify(e instanceof Error ? e.message : String(e)) }, 'open link failed');
    return { error: 'Something went wrong' };
  }
}

// ── Projects ────────────────────────────────────────────────────────────────

export const createProjectAction: Core<{ id: string; slug: string }> = async (ctx, user, fd) => {
  const p = await createProject(ctx, currentActor(user), { entityId: req(fd, 'entityId'), name: req(fd, 'name') });
  return { id: p.id, slug: p.slug };
};
export async function createProjectForm(_: ActionState, fd: FormData) {
  'use server';
  return run(createProjectAction, fd, (r) => ({ ok: `Project “${r.slug}” created.` }));
}

export const renameProjectAction: Core<void> = (ctx, user, fd) => renameProject(ctx, currentActor(user), { projectId: req(fd, 'projectId'), name: str(fd, 'name') });
export async function renameProjectForm(_: ActionState, fd: FormData) {
  'use server';
  return run(renameProjectAction, fd, () => ({ ok: 'Renamed.' }));
}

// ── Folders ─────────────────────────────────────────────────────────────────

/** In a project's root (`projectId`) or a top-level folder (`parentId`). */
export const createFolderAction: Core<{ id: string; name: string }> = async (ctx, user, fd) => {
  const f = await createFolder(ctx, currentActor(user), { projectId: optional(fd, 'projectId'), parentId: optional(fd, 'parentId'), name: req(fd, 'name') });
  return { id: f.id, name: f.name };
};
export async function createFolderForm(_: ActionState, fd: FormData) {
  'use server';
  return run(createFolderAction, fd, (r) => ({ ok: `Folder “${r.name}” created.` }));
}

export const renameFolderAction: Core<void> = (ctx, user, fd) => renameFolder(ctx, currentActor(user), { folderId: req(fd, 'folderId'), name: str(fd, 'name') });
export async function renameFolderForm(_: ActionState, fd: FormData) {
  'use server';
  return run(renameFolderAction, fd, () => ({ ok: 'Renamed.' }));
}

/** Deletes the folder with everything in it (restorable for 30 days), then goes to `returnTo`. */
export const deleteFolderAction: Core<{ artifacts: number; folders: number }> = (ctx, user, fd) => deleteFolder(ctx, currentActor(user), req(fd, 'folderId'));
export async function deleteFolderForm(_: ActionState, fd: FormData) {
  'use server';
  const r = await run(deleteFolderAction, fd, () => null);
  if (r?.error) return r;
  redirect(safeReturnTo(str(fd, 'returnTo') || '/'));
}

export const restoreFolderAction: Core<void> = (ctx, user, fd) => restoreFolder(ctx, currentActor(user), req(fd, 'folderId'));
export async function restoreFolderForm(_: ActionState, fd: FormData) {
  'use server';
  return run(restoreFolderAction, fd, () => ({ ok: 'Restored.' }));
}

/** archived = '1' archives, anything else unarchives. */
export const setProjectArchivedAction: Core<void> = (ctx, user, fd) =>
  setProjectArchived(ctx, currentActor(user), { projectId: req(fd, 'projectId'), archived: str(fd, 'archived') === '1' });
export async function setProjectArchivedForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setProjectArchivedAction, fd, () => ({ ok: str(fd, 'archived') === '1' ? 'Archived. It no longer takes new artifacts or versions.' : 'Unarchived.' }));
}

// ── Artifacts ───────────────────────────────────────────────────────────────

export const deleteArtifactAction: Core<void> = (ctx, user, fd) => deleteArtifact(ctx, currentActor(user), req(fd, 'artifactId'));
export async function deleteArtifactForm(_: ActionState, fd: FormData) {
  'use server';
  const r = await run(deleteArtifactAction, fd, () => null);
  if (r?.error) return r;
  redirect(safeReturnTo(str(fd, 'returnTo') || '/'));
}

export const restoreArtifactAction: Core<void> = (ctx, user, fd) => restoreArtifact(ctx, currentActor(user), req(fd, 'artifactId'));
export async function restoreArtifactForm(_: ActionState, fd: FormData) {
  'use server';
  return run(restoreArtifactAction, fd, () => ({ ok: 'Restored.' }));
}

/** "Make current": the posted version's content becomes a new latest version. */
export const restoreVersionAction: Core<Version> = async (ctx, user, fd) => {
  const v = req(fd, 'version');
  const expected = optional(fd, 'expectedVersion');
  if (!/^\d+$/.test(v) || (expected !== undefined && !/^\d+$/.test(expected))) throw new InvalidInput('version must be a number', 'version');
  // Same budget as MCP publish/update/restore: Make current writes a new version too.
  const limited = await limitsFor(ctx).publishPerUser.hit(user.userId);
  if (!limited.ok) throw new DomainError('rate_limited', `Too many new versions; try again in ${limited.retryAfterSec}s`);
  // expectedVersion = the latest version when the page rendered: a publish in between becomes a Conflict, not a silent restore on top.
  return restoreVersion(ctx, currentActor(user), { artifactId: req(fd, 'artifactId'), version: Number(v), expectedVersion: expected === undefined ? undefined : Number(expected) });
};
export async function restoreVersionForm(_: ActionState, fd: FormData) {
  'use server';
  const r = await run(restoreVersionAction, fd, () => null);
  if (r?.error) return r;
  redirect(safeReturnTo(str(fd, 'returnTo') || '/'));
}

/** `to`: `p:<projectId>` (its root), `f:<folderId>`, or '' / 'none' = make it a loose (entity-level) artifact. */
export const moveArtifactAction: Core<void> = (ctx, user, fd) =>
  moveArtifact(ctx, currentActor(user), { artifactId: req(fd, 'artifactId'), ...parseDestination(str(fd, 'to')) });
export async function moveArtifactForm(_: ActionState, fd: FormData) {
  'use server';
  return run(moveArtifactAction, fd, () => ({ ok: 'Moved.' }));
}

// ── Tags ────────────────────────────────────────────────────────────────────

/** Tags arrive as repeated `tag` fields (checkboxes + typed new names). */
export const setTagsAction: Core<string[]> = (ctx, user, fd) =>
  setTags(ctx, currentActor(user), { target: target(fd), names: fd.getAll('tag').map(String).filter((t) => t.trim()) });
export async function setTagsForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setTagsAction, fd, () => ({ ok: 'Tags saved.' }));
}

export const renameTagAction: Core<void> = (ctx, user, fd) => renameTag(ctx, currentActor(user), { tagId: req(fd, 'tagId'), name: req(fd, 'name') });
export async function renameTagForm(_: ActionState, fd: FormData) {
  'use server';
  return run(renameTagAction, fd, () => ({ ok: 'Tag renamed.' }));
}

export const mergeTagsAction: Core<void> = (ctx, user, fd) => mergeTags(ctx, currentActor(user), { fromId: req(fd, 'fromId'), intoId: req(fd, 'intoId') });
export async function mergeTagsForm(_: ActionState, fd: FormData) {
  'use server';
  return run(mergeTagsAction, fd, () => ({ ok: 'Tags merged.' }));
}

export const deleteTagAction: Core<void> = (ctx, user, fd) => deleteTag(ctx, currentActor(user), req(fd, 'tagId'));
export async function deleteTagForm(_: ActionState, fd: FormData) {
  'use server';
  return run(deleteTagAction, fd, () => ({ ok: 'Tag deleted.' }));
}

// ── Comments ────────────────────────────────────────────────────────────────

/** `anchor` arrives as JSON from a hidden field (filled from the iframe selection); the domain validates it. */
const anchorField = (fd: FormData): Anchor | null => {
  const raw = str(fd, 'anchor');
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Anchor;
    if (!v || typeof v !== 'object') throw new Error();
    return v;
  } catch {
    throw new InvalidInput('anchor is malformed', 'anchor');
  }
};
const versionField = (fd: FormData) => {
  const v = str(fd, 'version');
  return /^\d+$/.test(v) ? Number(v) : undefined;
};

export const addCommentAction: Core<void> = async (ctx, user, fd) => {
  await addComment(ctx, currentActor(user), { artifactId: req(fd, 'artifactId'), version: versionField(fd), body: req(fd, 'body'), anchor: anchorField(fd) });
};
export async function addCommentForm(_: ActionState, fd: FormData) {
  'use server';
  return run(addCommentAction, fd, () => ({ ok: 'Comment added.' }));
}

export const replyCommentAction: Core<void> = async (ctx, user, fd) => {
  await replyComment(ctx, currentActor(user), { commentId: req(fd, 'commentId'), body: req(fd, 'body') });
};
export async function replyCommentForm(_: ActionState, fd: FormData) {
  'use server';
  return run(replyCommentAction, fd, () => ({ ok: 'Reply added.' }));
}

export const editCommentAction: Core<void> = (ctx, user, fd) => editComment(ctx, currentActor(user), { commentId: req(fd, 'commentId'), body: req(fd, 'body') });
export async function editCommentForm(_: ActionState, fd: FormData) {
  'use server';
  return run(editCommentAction, fd, () => ({ ok: 'Comment updated.' }));
}

export const deleteCommentAction: Core<void> = (ctx, user, fd) => deleteComment(ctx, currentActor(user), req(fd, 'commentId'));
export async function deleteCommentForm(_: ActionState, fd: FormData) {
  'use server';
  return run(deleteCommentAction, fd, () => ({ ok: 'Comment deleted.' }));
}

export const resolveCommentAction: Core<void> = (ctx, user, fd) =>
  setResolved(ctx, currentActor(user), { commentId: req(fd, 'commentId'), resolved: str(fd, 'resolved') === '1' });
export async function resolveCommentForm(_: ActionState, fd: FormData) {
  'use server';
  return run(resolveCommentAction, fd, () => null);
}

export const resolveAllAction: Core<{ resolved: string[] }> = (ctx, user, fd) =>
  resolveThreads(ctx, currentActor(user), { artifactId: req(fd, 'artifactId'), version: versionField(fd) });
export async function resolveAllForm(_: ActionState, fd: FormData) {
  'use server';
  return run(resolveAllAction, fd, (r) => ({ ok: r.resolved.length === 1 ? '1 thread resolved.' : `${r.resolved.length} threads resolved.` }));
}

export const enqueueDispatchAction: Core<void> = async (ctx, user, fd) => {
  await enqueueDispatch(ctx, currentActor(user), {
    artifactId: req(fd, 'artifactId'),
    version: versionField(fd),
    commentId: optional(fd, 'commentId') ?? null,
    note: str(fd, 'note') || null,
  });
};
export async function enqueueDispatchForm(_: ActionState, fd: FormData) {
  'use server';
  return run(enqueueDispatchAction, fd, () => ({ ok: 'Sent to agent queue.' }));
}

export const cancelDispatchAction: Core<void> = (ctx, user, fd) => cancelDispatch(ctx, currentActor(user), req(fd, 'dispatchId'));
export async function cancelDispatchForm(_: ActionState, fd: FormData) {
  'use server';
  return run(cancelDispatchAction, fd, () => ({ ok: 'Canceled agent feedback.' }));
}
