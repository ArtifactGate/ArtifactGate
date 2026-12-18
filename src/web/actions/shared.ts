import { revalidatePath } from 'next/cache';
import { type SessionUser } from '@/auth/sessions';
import { type Target } from '@/domain/access';
import type { Ctx } from '@/domain/ctx';
import { DomainError, InvalidInput } from '@/domain/errors';
import { getCtx } from '@/runtime';
import { requireUser } from '../session';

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

export type Core<T> = (ctx: Ctx, user: SessionUser, fd: FormData) => Promise<T>;

export const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
/** Optional id from a select: '' or the 'none' sentinel (Radix Select can't use an empty value) mean absent. */
export const NONE = 'none';
export const optional = (fd: FormData, k: string) => {
  const v = str(fd, k);
  return v && v !== NONE ? v : undefined;
};
export const req = (fd: FormData, k: string) => {
  const v = str(fd, k);
  if (!v) throw new InvalidInput(`${k} required`, k);
  return v;
};
export const target = (fd: FormData): Target => {
  const type = str(fd, 'type');
  if (type !== 'project' && type !== 'folder' && type !== 'artifact') throw new InvalidInput('type must be project, folder or artifact', 'type');
  return { type, id: req(fd, 'id') };
};
export const entityRole = (fd: FormData) => {
  const r = str(fd, 'role');
  if (r !== 'admin' && r !== 'member') throw new InvalidInput('role must be admin or member', 'role');
  return r;
};

export const invited = (r: { url: string; emailed: boolean }) => ({ inviteUrl: r.url, emailed: r.emailed });
/** Invite result: say whether the link was emailed; the link is always shown so it can be sent by hand too. */
export const inviteView = (r: { inviteUrl?: string; emailed?: boolean }, lead: string): ActionState => ({
  ok: r.emailed ? `${lead} We emailed them an invite (valid 14 days); the link is below too.` : `${lead} Send them the invite link below (valid 14 days).`,
  secret: { label: 'Invite link', value: r.inviteUrl! },
});

export async function run<T>(core: Core<T>, fd: FormData, view: (r: T) => ActionState): Promise<ActionState> {
  const ctx = await getCtx();
  const user = await requireUser();
  let result: ActionState;
  try {
    result = view(await core(ctx, user, fd));
  } catch (e) {
    if (e instanceof DomainError) return { error: e.message };
    ctx.log.error({ err: e }, 'web action failed'); // pino's err serializer keeps the type and stack
    return { error: 'Something went wrong' };
  }
  revalidatePath('/', 'layout');
  return result;
}
