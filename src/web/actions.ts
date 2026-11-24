import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createIdp, updateIdp } from '@/auth/idps';
import { revokeUserSessions, SESSION_COOKIE, type SessionUser } from '@/auth/sessions';
import { adminResetTwoFactor, beginTwoFactor, confirmTwoFactor, disableTwoFactor, regenerateRecoveryCodes } from '@/auth/two-factor';
import { approveAuthorization, callbackUrl, OAuthError, parseAuthorizeRequest } from '@/auth/oauth';
import { approveCliLogin, cliCallbackUrl, parseCliLoginParams } from '@/auth/cli-login';
import { createApiToken, rotateApiToken, revokeApiToken, setTokenPermission } from '@/auth/tokens';
import { createServiceAccount, createServiceToken, setServiceAccountActive } from '@/domain/service-accounts';
import { changePassword, setPassword } from '@/auth/password-login';
import { adminResetLink, sendVerification } from '@/auth/password-reset';
import { requireRole, type Target } from '@/domain/access';
import type { Ctx } from '@/domain/ctx';
import { addEntityMember, createEntity, removeEntityMember, requireEntityAdmin, updateEntitySettings } from '@/domain/entities';
import { DomainError, Forbidden, InvalidInput } from '@/domain/errors';
import { limitsFor } from '@/ops/rate-limit';
import { createInvite, revokeInvite } from '@/domain/invites';
import { deleteArtifact, moveArtifact, restoreArtifact, restoreVersion, type Version } from '@/domain/artifacts';
import { addComment, deleteComment, editComment, replyComment, resolveThreads, setResolved, type Anchor } from '@/domain/comments';
import { cancelDispatch, enqueueDispatch } from '@/domain/dispatch';
import { createProject, renameProject, setProjectArchived } from '@/domain/projects';
import { createGroupGrant, deleteGroupGrant, setGroupGrantRole } from '@/domain/group-grants';
import { linkDomain, unlinkDomain } from '@/domain/entity-domains';
import { deleteTag, mergeTags, renameTag, setTags } from '@/domain/tags';
import { safeReturnTo } from '@/auth/oidc';
import { removeShareMember, setShareMember } from '@/domain/sharing';
import { deactivateUser, findUserIdByEmail, normalizeEmail, reactivateUser } from '@/domain/users';
import { resolveArtifactLink } from '@/domain/links';
import { getCtx } from '@/runtime';
import { currentActor, requireUser } from './session';
import { createPublicLink, removePublicLink, setPublicLinksAllowed } from '@/domain/public-links';

/*
 * Each action is a testable core `(ctx, user, formData)` that throws domain errors, plus a server function
 * (inline 'use server', so the cores are never exposed as endpoints) that resolves ctx + session, maps errors
 * to a message, and revalidates. Server functions take (prevState, formData) for useActionState.
 */

export type ActionState = {
  error?: string;
  ok?: string;
  /** Shown once (token, invite link), with a copy button. */
  secret?: { label: string; value: string };
  snippets?: { label: string; code: string }[];
} | null;

type Core<T> = (ctx: Ctx, user: SessionUser, fd: FormData) => Promise<T>;

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
/** Optional id from a select: '' or the 'none' sentinel (Radix Select can't use an empty value) mean absent. */
export const NONE = 'none';
const optional = (fd: FormData, k: string) => {
  const v = str(fd, k);
  return v && v !== NONE ? v : undefined;
};
const req = (fd: FormData, k: string) => {
  const v = str(fd, k);
  if (!v) throw new InvalidInput(`${k} required`, k);
  return v;
};
const target = (fd: FormData): Target => {
  const type = str(fd, 'type');
  if (type !== 'project' && type !== 'artifact') throw new InvalidInput('type must be project or artifact', 'type');
  return { type, id: req(fd, 'id') };
};
const entityRole = (fd: FormData) => {
  const r = str(fd, 'role');
  if (r !== 'admin' && r !== 'member') throw new InvalidInput('role must be admin or member', 'role');
  return r;
};

const invited = (r: { url: string; emailed: boolean }) => ({ inviteUrl: r.url, emailed: r.emailed });
/** Invite result: say whether the link was emailed; the link is always shown so it can be sent by hand too. */
const inviteView = (r: { inviteUrl?: string; emailed?: boolean }, lead: string): ActionState => ({
  ok: r.emailed ? `${lead} We emailed them an invite (valid 14 days); the link is below too.` : `${lead} Send them the invite link below (valid 14 days).`,
  secret: { label: 'Invite link', value: r.inviteUrl! },
});

async function run<T>(core: Core<T>, fd: FormData, view: (r: T) => ActionState): Promise<ActionState> {
  const ctx = await getCtx();
  const user = await requireUser();
  let result: ActionState;
  try {
    result = view(await core(ctx, user, fd));
  } catch (e) {
    if (e instanceof DomainError) return { error: e.message };
    ctx.log.error({ err: JSON.stringify(e instanceof Error ? e.message : String(e)) }, 'web action failed');
    return { error: 'Something went wrong' };
  }
  revalidatePath('/', 'layout');
  return result;
}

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

/** toProjectId '' or 'none' = make it a loose (entity-level) artifact. */
export const moveArtifactAction: Core<void> = (ctx, user, fd) =>
  moveArtifact(ctx, currentActor(user), { artifactId: req(fd, 'artifactId'), toProjectId: optional(fd, 'toProjectId') ?? null });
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

// ── Sharing ─────────────────────────────────────────────────────────────────

/** Existing user → gets the role now; unknown email → invite link (shown once). */
export const shareAction: Core<{ inviteUrl?: string; emailed?: boolean }> = async (ctx, user, fd) => {
  const t = target(fd);
  const email = req(fd, 'email');
  const role = req(fd, 'role');
  // Authorize before looking the email up, so the outcome never reveals whether an account exists.
  await requireRole(ctx, currentActor(user), t, 'owner');
  const userId = await findUserIdByEmail(ctx, email);
  if (userId) {
    await setShareMember(ctx, currentActor(user), t, userId, role);
    return {};
  }
  return invited(await createInvite(ctx, currentActor(user), { email, scope: t.type, targetId: t.id, role }));
};
export const createPublicLinkAction: Core<{ url: string }> = (ctx, user, fd) => createPublicLink(ctx, currentActor(user), req(fd, 'artifactId'));
export async function createPublicLinkForm(_: ActionState, fd: FormData) {
  'use server';
  return run(createPublicLinkAction, fd, (r) => ({ ok: 'Public link created.', secret: { label: 'Public link (anyone with it can view the latest version)', value: r.url } }));
}
export const removePublicLinkAction: Core<void> = (ctx, user, fd) => removePublicLink(ctx, currentActor(user), req(fd, 'artifactId'));
export async function removePublicLinkForm(_: ActionState, fd: FormData) {
  'use server';
  return run(removePublicLinkAction, fd, () => ({ ok: 'Public link turned off.' }));
}

export async function shareForm(_: ActionState, fd: FormData) {
  'use server';
  return run(shareAction, fd, (r) => r.inviteUrl
    ? inviteView(r, 'No account with that email yet.')
    : { ok: 'Access updated.' });
}

/** Role change for someone already on the list: by user id, never by email (an unverified account's email would
 * look unknown and turn the change into an invite). setShareMember checks owner rights first. */
export const setShareRoleAction: Core<void> = (ctx, user, fd) =>
  setShareMember(ctx, currentActor(user), target(fd), req(fd, 'userId'), req(fd, 'role'), { onlyExisting: true }); // never adds anyone
export async function setShareRoleForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setShareRoleAction, fd, () => ({ ok: 'Access updated.' }));
}

export const removeShareAction: Core<void> = (ctx, user, fd) => removeShareMember(ctx, currentActor(user), target(fd), req(fd, 'userId'));
export async function removeShareForm(_: ActionState, fd: FormData) {
  'use server';
  return run(removeShareAction, fd, () => null);
}

export const revokeInviteAction: Core<void> = (ctx, user, fd) => revokeInvite(ctx, currentActor(user), req(fd, 'inviteId'));
export async function revokeInviteForm(_: ActionState, fd: FormData) {
  'use server';
  return run(revokeInviteAction, fd, () => null);
}

// ── Entity administration ───────────────────────────────────────────────────

export const setMemberRoleAction: Core<void> = (ctx, user, fd) =>
  addEntityMember(ctx, currentActor(user), req(fd, 'entityId'), req(fd, 'userId'), entityRole(fd));
export async function setMemberRoleForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setMemberRoleAction, fd, () => ({ ok: 'Saved.' }));
}

export const removeMemberAction: Core<void> = (ctx, user, fd) => removeEntityMember(ctx, currentActor(user), req(fd, 'entityId'), req(fd, 'userId'));
export async function removeMemberForm(_: ActionState, fd: FormData) {
  'use server';
  return run(removeMemberAction, fd, () => null);
}

/** Existing user → added now; unknown email → invite link. */
export const inviteMemberAction: Core<{ inviteUrl?: string; emailed?: boolean }> = async (ctx, user, fd) => {
  const entityId = req(fd, 'entityId');
  const email = req(fd, 'email');
  const role = entityRole(fd);
  // Authorize before looking the email up (no account enumeration; non-members get NotFound).
  await requireEntityAdmin(ctx, currentActor(user), entityId);
  const userId = await findUserIdByEmail(ctx, email);
  if (userId) {
    await addEntityMember(ctx, currentActor(user), entityId, userId, role);
    return {};
  }
  return invited(await createInvite(ctx, currentActor(user), { email, scope: 'entity', targetId: entityId, role }));
};
export async function inviteMemberForm(_: ActionState, fd: FormData) {
  'use server';
  return run(inviteMemberAction, fd, (r) => r.inviteUrl
    ? inviteView(r, 'No account with that email yet.')
    : { ok: 'Member added.' });
}

export const updateEntityAction: Core<void> = async (ctx, user, fd) => {
  const entityId = req(fd, 'entityId');
  await updateEntitySettings(ctx, currentActor(user), entityId, { name: req(fd, 'name'), allowExternalSharing: fd.get('allowExternalSharing') === 'on' });
  await setPublicLinksAllowed(ctx, currentActor(user), entityId, fd.get('allowPublicLinks') === 'on');
};
export async function updateEntityForm(_: ActionState, fd: FormData) {
  'use server';
  return run(updateEntityAction, fd, () => ({ ok: 'Settings saved.' }));
}

// ── Tokens ──────────────────────────────────────────────────────────────────

export function mcpSnippets(appUrl: string, token: string): { label: string; code: string }[] {
  const url = `${appUrl}/mcp`;
  return [
    { label: 'Claude Code', code: `claude mcp add --transport http artifactgate ${url} --header "Authorization: Bearer ${token}"` },
    { label: 'Codex', code: `# ~/.codex/config.toml\n[mcp_servers.artifactgate]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }` },
    {
      label: 'Cursor',
      code: `// ~/.cursor/mcp.json\n${JSON.stringify({ mcpServers: { artifactgate: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2)}`,
    },
  ];
}

export const createTokenAction: Core<{ token: string; snippets: { label: string; code: string }[] }> = async (ctx, user, fd) => {
  const scope = str(fd, 'scope');
  if (scope !== 'read' && scope !== 'write') throw new InvalidInput('scope must be read or write', 'scope');
  // "Limit to": e:<entity id> or p:<project id> (NONE = everything the user can reach).
  const limit = optional(fd, 'limit') ?? (optional(fd, 'entityId') ? `e:${optional(fd, 'entityId')}` : undefined);
  const narrow = limit?.startsWith('p:') ? { projectId: limit.slice(2) } : limit?.startsWith('e:') ? { entityId: limit.slice(2) } : {};
  const { token } = await createApiToken(ctx, currentActor(user), { name: req(fd, 'name'), scope, ...narrow });
  return { token, snippets: mcpSnippets(ctx.config.appUrl, token) };
};

/** New secret for an existing token (same settings); the old one stops working at once. */
export const rotateTokenAction: Core<{ token: string }> = async (ctx, user, fd) => ({ token: (await rotateApiToken(ctx, currentActor(user), req(fd, 'tokenId'))).token });
export async function rotateTokenForm(_: ActionState, fd: FormData) {
  'use server';
  return run(rotateTokenAction, fd, (r) => ({ ok: 'New token created; the old one no longer works.', secret: { label: 'Token', value: r.token } }));
}

export const createServiceAccountAction: Core<{ id: string; email: string }> = (ctx, user, fd) =>
  createServiceAccount(ctx, currentActor(user), { entityId: req(fd, 'entityId'), name: req(fd, 'name') });
export async function createServiceAccountForm(_: ActionState, fd: FormData) {
  'use server';
  return run(createServiceAccountAction, fd, (r) => ({ ok: `Service account created (${r.email}). Share projects with that address, then create a token.` }));
}

export const createServiceTokenAction: Core<{ token: string; snippets: { label: string; code: string }[] }> = async (ctx, user, fd) => {
  const scope = str(fd, 'scope');
  if (scope !== 'read' && scope !== 'write') throw new InvalidInput('scope must be read or write', 'scope');
  const { token } = await createServiceToken(ctx, currentActor(user), { serviceId: req(fd, 'serviceId'), name: req(fd, 'name'), scope, projectId: optional(fd, 'projectId') });
  return { token, snippets: mcpSnippets(ctx.config.appUrl, token) };
};
export async function createServiceTokenForm(_: ActionState, fd: FormData) {
  'use server';
  return run(createServiceTokenAction, fd, (r) => ({ ok: 'Token created.', secret: { label: 'Token', value: r.token }, snippets: r.snippets }));
}

export const setServiceActiveAction: Core<void> = (ctx, user, fd) => setServiceAccountActive(ctx, currentActor(user), req(fd, 'serviceId'), str(fd, 'active') === '1');
export async function setServiceActiveForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setServiceActiveAction, fd, () => ({ ok: str(fd, 'active') === '1' ? 'Reactivated.' : 'Deactivated; its tokens are revoked.' }));
}
export async function createTokenForm(_: ActionState, fd: FormData) {
  'use server';
  return run(createTokenAction, fd, (r) => ({
    ok: 'Token created.', secret: { label: 'Token', value: r.token }, snippets: r.snippets,
  }));
}

/** /oauth/authorize: the signed-in user approves or denies an MCP client; the browser goes back to its redirect URI. */
export async function oauthDecision(fd: FormData) {
  'use server';
  const params = Object.fromEntries([...fd.entries()].filter(([k, v]) => k.startsWith('q_') && typeof v === 'string').map(([k, v]) => [k.slice(2), v]));
  const back = `/oauth/authorize?${new URLSearchParams(params as Record<string, string>)}`;
  const ctx = await getCtx();
  const user = await requireUser(back);
  const parsed = await parseAuthorizeRequest(ctx, params);
  if ('fatal' in parsed) redirect(back); // the page explains it
  if (fd.get('decision') !== 'approve') redirect(callbackUrl(ctx, parsed.ok.redirectUri, { error: 'access_denied', error_description: 'the user declined', state: parsed.ok.state }));
  let target: string;
  try {
    target = await approveAuthorization(ctx, currentActor(user), parsed.ok, str(fd, 'scope') === 'read' ? 'read' : 'write');
  } catch (e) {
    if (!(e instanceof OAuthError)) throw e;
    target = callbackUrl(ctx, parsed.ok.redirectUri, { error: e.error, error_description: e.description, state: parsed.ok.state });
  }
  redirect(target);
}

/** /cli/login: approve (mint a one-time code) or deny, then send the browser back to the CLI's loopback listener. */
export async function cliLoginDecision(fd: FormData) {
  'use server';
  const p = parseCliLoginParams(Object.fromEntries(fd));
  if (!p) redirect('/cli/login');
  const back = new URLSearchParams({ port: String(p.port), state: p.state, challenge: p.challenge, name: p.name });
  const ctx = await getCtx();
  const user = await requireUser(`/cli/login?${back}`); // an expired session comes back to the same request
  if (fd.get('decision') !== 'approve') redirect(cliCallbackUrl(p, { error: 'access_denied' }));
  let code: string;
  try {
    code = await approveCliLogin(ctx, currentActor(user), { challenge: p.challenge, name: p.name, scope: str(fd, 'scope') || 'write' });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    back.set('error', e instanceof Forbidden ? 'tokens_off' : 'invalid'); // a code: the page shows fixed text only
    redirect(`/cli/login?${back}`);
  }
  redirect(cliCallbackUrl(p, { code }));
}

export const revokeTokenAction: Core<void> = (ctx, user, fd) => revokeApiToken(ctx, currentActor(user), req(fd, 'tokenId'));
export async function revokeTokenForm(_: ActionState, fd: FormData) {
  'use server';
  return run(revokeTokenAction, fd, () => null);
}

// ── Instance admin ──────────────────────────────────────────────────────────

export const addIdpAction: Core<{ id: string }> = (ctx, user, fd) => {
  const kind = str(fd, 'kind');
  if (kind !== 'google' && kind !== 'oidc') throw new InvalidInput('kind must be google or oidc', 'kind');
  return createIdp(ctx, currentActor(user), {
    kind, name: str(fd, 'name'), issuer: kind === 'google' ? 'https://accounts.google.com' : req(fd, 'issuer'),
    clientId: str(fd, 'clientId'), clientSecret: str(fd, 'clientSecret'),
  });
};
export async function addIdpForm(_: ActionState, fd: FormData) {
  'use server';
  return run(addIdpAction, fd, () => ({ ok: 'Provider added and enabled.' }));
}

/** Only fields present in the form change; a blank secret keeps the stored one, `noSecret` clears it (public client). */
export const updateIdpAction: Core<void> = async (ctx, user, fd) => {
  if (fd.has('noSecret') && str(fd, 'clientSecret')) throw new InvalidInput('Either type a new secret or remove it, not both', 'clientSecret');
  return updateIdpPatch(ctx, user, fd);
};
const updateIdpPatch: Core<void> = (ctx, user, fd) => updateIdp(ctx, currentActor(user), req(fd, 'id'), {
  ...(fd.has('name') && { name: str(fd, 'name') }),
  ...(fd.has('clientId') && { clientId: str(fd, 'clientId') }),
  ...(str(fd, 'clientSecret') && { clientSecret: str(fd, 'clientSecret') }),
  ...(fd.has('noSecret') && { clientSecret: '' }),
  ...(fd.has('enabled') && { enabled: str(fd, 'enabled') === '1' }),
});
export async function updateIdpForm(_: ActionState, fd: FormData) {
  'use server';
  return run(updateIdpAction, fd, () => ({ ok: 'Saved.' }));
}

/** Creates the entity; its first admin is added now if they have an account, else gets an invite link. */
export const createEntityAction: Core<{ inviteUrl?: string; emailed?: boolean }> = async (ctx, user, fd) => {
  const actor = currentActor(user);
  const email = normalizeEmail(req(fd, 'adminEmail')); // before createEntity: a bad email must not leave an admin-less entity
  const userId = await findUserIdByEmail(ctx, email);
  // An existing admin is added in the entity's own transaction; otherwise they get an admin invite.
  const { id } = await createEntity(ctx, actor, { slug: str(fd, 'slug'), name: str(fd, 'name'), ...(userId && { adminUserId: userId }) });
  if (userId) return {};
  return invited(await createInvite(ctx, actor, { email, scope: 'entity', targetId: id, role: 'admin' }));
};
export async function createEntityForm(_: ActionState, fd: FormData) {
  'use server';
  return run(createEntityAction, fd, (r) => r.inviteUrl
    ? inviteView(r, 'Entity created. Its admin has no account yet.')
    : { ok: 'Entity created.' });
}

export const setTokenPermissionAction: Core<void> = (ctx, user, fd) =>
  setTokenPermission(ctx, currentActor(user), req(fd, 'userId'), str(fd, 'allowed') === '1');
export async function setTokenPermissionForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setTokenPermissionAction, fd, () => ({ ok: str(fd, 'allowed') === '1' ? 'API tokens allowed.' : 'API tokens turned off and existing tokens revoked.' }));
}

export const setUserStatusAction: Core<void> = (ctx, user, fd) =>
  (str(fd, 'status') === 'active' ? reactivateUser : deactivateUser)(ctx, currentActor(user), req(fd, 'userId'));
export async function setUserStatusForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setUserStatusAction, fd, () => null);
}

// ── Account ─────────────────────────────────────────────────────────────────

export async function signOutEverywhere() {
  'use server';
  const ctx = await getCtx();
  const user = await requireUser();
  await revokeUserSessions(ctx, user.userId, currentActor(user));
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login');
}

// ── Password (signed in) ────────────────────────────────────────────────────

/** `password` + `confirm` must match; returns the password. */
export const confirmedPassword = (fd: FormData) => {
  const pw = String(fd.get('password') ?? '');
  if (pw !== String(fd.get('confirm') ?? '')) throw new InvalidInput('Passwords do not match.', 'confirm');
  return pw;
};

// ── Two-factor ──────────────────────────────────────────────────────────────

const codesSecret = (codes: string[]) => ({ label: 'Recovery codes (each works once; keep them somewhere safe)', value: codes.join('\n') });
export const beginTwoFactorAction: Core<void> = (ctx, user, fd) => beginTwoFactor(ctx, currentActor(user), { password: String(fd.get('password') ?? '') });
export async function beginTwoFactorForm(_: ActionState, fd: FormData) {
  'use server';
  return run(beginTwoFactorAction, fd, () => null);
}
export const confirmTwoFactorAction: Core<string[]> = (ctx, user, fd) =>
  confirmTwoFactor(ctx, currentActor(user), { password: String(fd.get('password') ?? ''), code: str(fd, 'code'), keepSessionId: user.sessionId });
export async function confirmTwoFactorForm(_: ActionState, fd: FormData) {
  'use server';
  return run(confirmTwoFactorAction, fd, (codes) => ({ ok: 'Two-factor sign-in is on. Other browsers were signed out.', secret: codesSecret(codes) }));
}
export const disableTwoFactorAction: Core<void> = (ctx, user, fd) =>
  disableTwoFactor(ctx, currentActor(user), { password: String(fd.get('password') ?? ''), code: str(fd, 'code'), keepSessionId: user.sessionId });
export async function disableTwoFactorForm(_: ActionState, fd: FormData) {
  'use server';
  return run(disableTwoFactorAction, fd, () => ({ ok: 'Two-factor sign-in is off.' }));
}
export const regenerateRecoveryAction: Core<string[]> = (ctx, user, fd) => regenerateRecoveryCodes(ctx, currentActor(user), { password: String(fd.get('password') ?? ''), code: str(fd, 'code') });
export async function regenerateRecoveryForm(_: ActionState, fd: FormData) {
  'use server';
  return run(regenerateRecoveryAction, fd, (codes) => ({ ok: 'New recovery codes: the old ones no longer work.', secret: codesSecret(codes) }));
}
export const adminResetTwoFactorAction: Core<void> = (ctx, user, fd) => adminResetTwoFactor(ctx, currentActor(user), req(fd, 'userId'));
export async function adminResetTwoFactorForm(_: ActionState, fd: FormData) {
  'use server';
  return run(adminResetTwoFactorAction, fd, () => ({ ok: 'Two-factor removed. The user signs in with the password alone until they set it up again.' }));
}

export const setPasswordAction: Core<void> = async (ctx, user, fd) =>
  setPassword(ctx, currentActor(user), { password: confirmedPassword(fd), keepSessionId: user.sessionId });
export async function setPasswordForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setPasswordAction, fd, () => ({ ok: 'Password set. Other browsers were signed out.' }));
}

export const changePasswordAction: Core<void> = async (ctx, user, fd) =>
  changePassword(ctx, currentActor(user), { current: String(fd.get('current') ?? ''), next: confirmedPassword(fd), keepSessionId: user.sessionId });
export async function changePasswordForm(_: ActionState, fd: FormData) {
  'use server';
  return run(changePasswordAction, fd, () => ({ ok: 'Password changed. Other browsers were signed out.' }));
}

export const sendVerificationAction: Core<boolean> = (ctx, user) => sendVerification(ctx, currentActor(user));
export async function sendVerificationForm(_: ActionState, fd: FormData) {
  'use server';
  return run(sendVerificationAction, fd, (sent) => sent ? { ok: 'Check your inbox for the confirmation link.' } : { error: 'Couldn’t send the email. Ask an administrator.' });
}

export const adminResetLinkAction: Core<string> = (ctx, user, fd) => adminResetLink(ctx, currentActor(user), req(fd, 'userId'));
export async function adminResetLinkForm(_: ActionState, fd: FormData) {
  'use server';
  return run(adminResetLinkAction, fd, (url) => ({ ok: 'Send this link to the user. It works once, for 1 hour.', secret: { label: 'Password reset link', value: url } }));
}

// ── Google groups + linked domains ──────────────────────────────────────────

const grantScope = (fd: FormData) => {
  const s = str(fd, 'scope');
  if (s !== 'entity' && s !== 'project' && s !== 'artifact') throw new InvalidInput('scope must be entity, project or artifact', 'scope');
  return s;
};

export const createGroupGrantAction: Core<string> = async (ctx, user, fd) =>
  (await createGroupGrant(ctx, currentActor(user), { scope: grantScope(fd), targetId: req(fd, 'targetId'), groupEmail: req(fd, 'groupEmail') })).id;
export async function createGroupGrantForm(_: ActionState, fd: FormData) {
  'use server';
  return run(createGroupGrantAction, fd, () => ({ ok: 'Group added. Its members get access when they sign in with Google, and at every sync.' }));
}

export const setGroupGrantRoleAction: Core<void> = (ctx, user, fd) => setGroupGrantRole(ctx, currentActor(user), req(fd, 'grantId'), req(fd, 'role'));
export async function setGroupGrantRoleForm(_: ActionState, fd: FormData) {
  'use server';
  return run(setGroupGrantRoleAction, fd, () => ({ ok: 'Group role saved.' }));
}

export const deleteGroupGrantAction: Core<void> = (ctx, user, fd) => deleteGroupGrant(ctx, currentActor(user), req(fd, 'grantId'));
export async function deleteGroupGrantForm(_: ActionState, fd: FormData) {
  'use server';
  return run(deleteGroupGrantAction, fd, () => ({ ok: 'Group removed. Access it gave is gone; direct access is unchanged.' }));
}

export const linkDomainAction: Core<void> = (ctx, user, fd) => linkDomain(ctx, currentActor(user), req(fd, 'entityId'), req(fd, 'domain'));
export async function linkDomainForm(_: ActionState, fd: FormData) {
  'use server';
  return run(linkDomainAction, fd, () => ({ ok: 'Domain linked. People from it join as members when they sign in with Google.' }));
}

export const unlinkDomainAction: Core<void> = (ctx, user, fd) => unlinkDomain(ctx, currentActor(user), req(fd, 'entityId'), req(fd, 'domain'));
export async function unlinkDomainForm(_: ActionState, fd: FormData) {
  'use server';
  return run(unlinkDomainAction, fd, () => ({ ok: 'Domain unlinked. Members who joined through it were removed.' }));
}
