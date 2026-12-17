import Link from 'next/link';
import { MailIcon, UsersIcon } from 'lucide-react';
import type { SessionUser } from '@/auth/sessions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { groupGrantRoles } from '@/domain/group-grants';
import { getCtx } from '@/runtime';
import {
  createGroupGrantForm, deleteGroupGrantForm, removeShareForm, revokeInviteForm, setGroupGrantRoleForm, setShareRoleForm, shareForm,
} from './actions';
import { SourceBadge } from './group-grants';
import { fmtDate, isPast, currentActor, orNotFound } from './session';
import { AutoRoleSelect, CopyLinkButton, Reveal, ShareDialogFrame } from './share-dialog-client';
import { initials, loadShare, memberEditable, type ShareTarget } from './share-data';
import { PublicLinkControls, showPublicLink } from './public-link';
import { ActionForm, FormSelect } from './ui';

const ROLES = ['viewer', 'commenter', 'editor', 'owner'];
const cap = (r: string) => r[0].toUpperCase() + r.slice(1);
const AVATARS = [
  'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200', 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
  'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200', 'bg-pink-100 text-pink-800 dark:bg-pink-950 dark:text-pink-200',
  'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200', 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
];
const avatarClass = (key: string) => AVATARS[[...key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % AVATARS.length];

function Heading({ children }: { children: React.ReactNode }) {
  return <h3 className="pt-4 pb-1 text-sm font-semibold first:pt-0">{children}</h3>;
}

/**
 * Google-Drive-style share dialog (shown over the page by the intercepted /share route). Owners manage people,
 * invites and groups; everyone else sees who has access. Both get Copy link. Authorization stays in the domain:
 * the actions refuse whatever this hides.
 */
export async function ShareDialog({ target, user, link }: { target: ShareTarget; user: SessionUser; link: string }) {
  const ctx = await getCtx();
  const d = await orNotFound(loadShare(ctx, currentActor(user), target));
  const base = { type: target.type, id: target.id };
  const description = !d.canManage
    ? 'Only owners can change who has access. Send the link to someone who already has access.'
    : target.type === 'project' ? 'Access applies to every artifact in this project.'
      : d.scopeNote ? <>Access to this artifact only. Members of <Link className="underline" href={d.scopeNote.projectPath}>{d.scopeNote.projectName}</Link> also have access.</>
        : 'Access to this artifact only.';

  return (
    <ShareDialogFrame title={d.title} description={description} footer={<CopyLinkButton url={link} />}>
      {d.canManage && (
        <ActionForm action={shareForm} className="mb-4 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
          {/* Grid, not flex: the invite-link result spans the full width (col-span-full) instead of overflowing the row. */}
          <input type="hidden" name="type" value={target.type} />
          <input type="hidden" name="id" value={target.id} />
          <Input type="email" name="email" required placeholder="Add people by email" aria-label="Email" className="col-span-full h-10 sm:col-span-1" />
          <FormSelect name="role" defaultValue="viewer" options={ROLES.map((r) => ({ value: r, label: cap(r) }))} className="h-10 w-full" ariaLabel="Role" />
          <Button type="submit" className="h-10">Share</Button>
        </ActionForm>
      )}

      <Heading>People with access</Heading>
      {d.members.length ? (
        <ul className="grid">
          {d.members.map((m) => (
            <li key={m.userId} className="flex items-center gap-3 py-2">
              <span aria-hidden="true" className={`flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${avatarClass(m.email)}`}>{initials(m.name)}</span>
              <div className="grid min-w-0 flex-1">
                <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium">
                  <span className="truncate">{m.name}{m.userId === user.userId && ' (you)'}</span>
                  {m.external && <Badge variant="outline">external</Badge>}
                  <SourceBadge source={m.source} />
                </span>
                <span className="truncate text-xs text-muted-foreground">{m.email}</span>
              </div>
              {memberEditable(m, user.userId, d.canManage) ? (
                <AutoRoleSelect
                  role={m.role}
                  roles={ROLES}
                  label={`Role for ${m.email}`}
                  fields={{ ...base, userId: m.userId }}
                  save={setShareRoleForm}
                  remove={removeShareForm}
                  confirm={{ title: `Remove access for ${m.email}?` }}
                />
              ) : <span className="px-1.5 text-sm text-muted-foreground">{cap(m.role)}</span>}
            </li>
          ))}
        </ul>
      ) : <p className="py-2 text-sm text-muted-foreground">Only entity admins can see this yet.</p>}

      {d.canManage && d.pending.length > 0 && (
        <>
          <Heading>Pending invites</Heading>
          <ul className="grid">
            {d.pending.map((i) => (
              <li key={i.id} className="flex items-center gap-3 py-2">
                <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed text-muted-foreground"><MailIcon className="size-3.5" /></span>
                <div className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{i.email}</span>
                  <span className="text-xs text-muted-foreground">{cap(i.role)} · invite {isPast(i.expires_at) ? 'expired' : 'expires'} {fmtDate(i.expires_at)}</span>
                </div>
                <ActionForm action={revokeInviteForm}>
                  <input type="hidden" name="inviteId" value={i.id} />
                  <Button variant="ghost" size="sm" className="text-destructive" type="submit">Revoke</Button>
                </ActionForm>
              </li>
            ))}
          </ul>
        </>
      )}

      {d.groups && (
        <>
          <Heading>Google groups</Heading>
          <ul className="grid">
            {d.groups.map((g) => (
              <li key={g.id} className="flex items-center gap-3 py-2">
                <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><UsersIcon className="size-4" /></span>
                <div className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{g.groupEmail}</span>
                  {g.lastError
                    ? <span className="text-xs text-destructive">Last sync failed (access kept as it was)</span>
                    : <span className="text-xs text-muted-foreground">{g.memberCount} member{g.memberCount === 1 ? '' : 's'} · {g.lastSyncedAt ? `synced ${fmtDate(g.lastSyncedAt)}` : 'not synced yet'}</span>}
                </div>
                <AutoRoleSelect
                  role={g.role}
                  roles={groupGrantRoles(target.type)}
                  label={`Role for ${g.groupEmail}`}
                  fields={{ grantId: g.id }}
                  save={setGroupGrantRoleForm}
                  remove={deleteGroupGrantForm}
                  confirm={{ title: `Remove ${g.groupEmail}?`, description: 'People who only had access through this group lose it. Access given to them directly stays.' }}
                />
              </li>
            ))}
          </ul>
          <Reveal label="+ Add a Google group">
            <ActionForm action={createGroupGrantForm} className="flex flex-wrap gap-2 pt-2">
              <input type="hidden" name="scope" value={target.type} />
              <input type="hidden" name="targetId" value={target.id} />
              <Input type="email" name="groupEmail" required placeholder="team@yourco.com" aria-label="Group email" className="h-9 min-w-48 flex-1" />
              <Button type="submit" variant="outline">Add group</Button>
            </ActionForm>
          </Reveal>
        </>
      )}
      {d.publicLink && showPublicLink(d.publicLink) && (
        <>
          <Heading>Public link</Heading>
          <PublicLinkControls artifactId={target.id} state={d.publicLink} />
        </>
      )}
    </ShareDialogFrame>
  );
}
