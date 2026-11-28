import { requireRole } from '@/domain/access';
import { addEntityMember, removeEntityMember, requireEntityAdmin, updateEntitySettings } from '@/domain/entities';
import { InvalidInput } from '@/domain/errors';
import { createInvite, revokeInvite } from '@/domain/invites';
import { createGroupGrant, deleteGroupGrant, setGroupGrantRole } from '@/domain/group-grants';
import { linkDomain, unlinkDomain } from '@/domain/entity-domains';
import { removeShareMember, setShareMember } from '@/domain/sharing';
import { findUserIdByEmail } from '@/domain/users';
import { currentActor } from '../session';
import { createPublicLink, removePublicLink, setPublicLinksAllowed } from '@/domain/public-links';
import { str, req, target, entityRole, invited, inviteView, run, type ActionState, type Core } from './shared';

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
