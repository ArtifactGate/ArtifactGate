import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createIdp, updateIdp } from '@/auth/idps';
import { revokeUserSessions, SESSION_COOKIE } from '@/auth/sessions';
import { adminResetTwoFactor, beginTwoFactor, confirmTwoFactor, disableTwoFactor, regenerateRecoveryCodes } from '@/auth/two-factor';
import { approveAuthorization, callbackUrl, OAuthError, parseAuthorizeRequest } from '@/auth/oauth';
import { approveCliLogin, cliCallbackUrl, parseCliLoginParams } from '@/auth/cli-login';
import { createApiToken, rotateApiToken, revokeApiToken, setTokenPermission } from '@/auth/tokens';
import { createServiceAccount, createServiceToken, setServiceAccountActive } from '@/domain/service-accounts';
import { changePassword, setPassword } from '@/auth/password-login';
import { adminResetLink, sendVerification } from '@/auth/password-reset';
import { createEntity } from '@/domain/entities';
import { DomainError, Forbidden, InvalidInput } from '@/domain/errors';
import { createInvite } from '@/domain/invites';
import { deactivateUser, findUserIdByEmail, normalizeEmail, reactivateUser } from '@/domain/users';
import { getCtx } from '@/runtime';
import { currentActor, requireUser } from '../session';
import { str, optional, req, invited, inviteView, run, type ActionState, type Core } from './shared';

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
  const back = new URLSearchParams({ port: String(p.port), state: p.state, challenge: p.challenge, name: p.name, scope: p.scope });
  const ctx = await getCtx();
  const user = await requireUser(`/cli/login?${back}`); // an expired session comes back to the same request
  if (fd.get('decision') !== 'approve') redirect(cliCallbackUrl(p, { error: 'access_denied' }));
  let code: string;
  try {
    code = await approveCliLogin(ctx, currentActor(user), { challenge: p.challenge, name: p.name, scope: str(fd, 'scope') || 'write', requested: p.scope });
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
