import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getCtx } from '@/runtime';
import { loadShare } from '@/web/share-data';
import { removeShareForm, revokeInviteForm, setShareRoleForm, shareForm } from '@/web/actions';
import { Empty, Field, Page, PageHeader, Row, RowList, Section, SectionGrid, roleBadge } from '@/web/page';
import type { SessionUser } from '@/auth/sessions';
import { currentActor, fmtDate, isPast, orNotFound } from '@/web/session';
import { ActionForm, FormSelect } from '@/web/ui';
import { GroupGrantsSection, SourceBadge } from '@/web/group-grants';
import { PublicLinkControls } from '@/web/public-link';

const ROLES = ['viewer', 'commenter', 'editor', 'owner'].map((r) => ({ value: r, label: r[0].toUpperCase() + r.slice(1) }));

/** Sharing page body for a project or artifact. Routes sign the user in before the slug lookup (no existence probe while signed out). */
export async function SharePage({ type, id, user }: { type: 'project' | 'artifact'; id: string; user: SessionUser }) {
  const ctx = await getCtx();
  const actor = currentActor(user);
  const { title, backPath: back, scopeNote, members, pending, canManage, publicLink } = await orNotFound(loadShare(ctx, actor, { type, id }));
  const hidden = <><input type="hidden" name="type" value={type} /><input type="hidden" name="id" value={id} /></>;

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: '/', label: 'Home' }, { href: back, label: title }, { label: 'Sharing' }]}
        title={<>Share “{title}”</>}
        description={type === 'project' ? 'Access applies to every artifact in this project.' : scopeNote ? (
          <>Access to this artifact only. Members of <Link className="underline" href={`${scopeNote.projectPath}/share`}>{scopeNote.projectName}</Link> also have access.</>
        ) : 'Access to this artifact only.'}
      />

      <Section title="People with access" flush>
        {members.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead className="w-60">Role</TableHead>
                {canManage && <TableHead className="w-28 text-right"><span className="sr-only">Actions</span></TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((m) => (
                <TableRow key={m.userId}>
                  <TableCell>
                    <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium"><span className="truncate">{m.name}</span>{m.external && <Badge variant="outline">external</Badge>}<SourceBadge source={m.source} /></div>
                    <div className="truncate text-xs text-muted-foreground">{m.email}</div>
                  </TableCell>
                  <TableCell>
                    {canManage ? (
                      <ActionForm action={setShareRoleForm} className="flex items-center gap-2">
                        {hidden}
                        <input type="hidden" name="userId" value={m.userId} />
                        <FormSelect name="role" defaultValue={m.role} options={ROLES} className="w-32" ariaLabel={`Role for ${m.email}`} />
                        <Button variant="outline" type="submit">Save</Button>
                      </ActionForm>
                    ) : roleBadge(m.role)}
                  </TableCell>
                  {canManage && (
                    <TableCell className="text-right">
                      <ActionForm action={removeShareForm} confirm={{ title: `Remove access for ${m.email}?`, action: 'Remove' }}>
                        {hidden}
                        <input type="hidden" name="userId" value={m.userId} />
                        <Button variant="ghost" size="sm" className="text-destructive" type="submit">Remove</Button>
                      </ActionForm>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : <Empty>Only entity admins can see this yet.</Empty>}
      </Section>

      {canManage && (
        <>
          <SectionGrid>
            <Section title="Add people" description="Someone with an account gets access right away; for anyone else you get an invite link to send them.">
              <ActionForm action={shareForm} className="grid gap-4 sm:grid-cols-[1fr_9rem_auto] sm:items-end">
                {hidden}
                <Field label="Email" htmlFor="share-email"><Input id="share-email" type="email" name="email" required placeholder="name@company.com" /></Field>
                <Field label="Role" htmlFor="share-role"><FormSelect id="share-role" name="role" defaultValue="viewer" options={ROLES} /></Field>
                <Button type="submit">Share</Button>
              </ActionForm>
            </Section>

            <Section title="Pending invites" description="Invite links waiting to be accepted (valid 14 days)." flush>
              {pending.length ? (
                <RowList>
                  {pending.map((i) => (
                    <Row key={i.id}>
                      <div className="grid min-w-0">
                        <span className="truncate font-medium">{i.email}</span>
                        <span className="text-xs text-muted-foreground">{i.role} · {isPast(i.expires_at) ? 'expired' : 'expires'} {fmtDate(i.expires_at)}</span>
                      </div>
                      <ActionForm action={revokeInviteForm}>
                        <input type="hidden" name="inviteId" value={i.id} />
                        <Button variant="ghost" size="sm" className="text-destructive" type="submit">Revoke</Button>
                      </ActionForm>
                    </Row>
                  ))}
                </RowList>
              ) : <Empty>No pending invites.</Empty>}
            </Section>
          </SectionGrid>

          {ctx.config.google && <GroupGrantsSection ctx={ctx} actor={actor} scope={type} targetId={id} />}
          {publicLink && (publicLink.allowed || publicLink.link) && (
            <Section title="Public link" description="Anyone with the link can view the latest version, without signing in.">
              <PublicLinkControls artifactId={id} state={publicLink} />
            </Section>
          )}
        </>
      )}
    </Page>
  );
}
