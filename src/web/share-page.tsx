import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getArtifact } from '@/domain/artifacts';
import { Forbidden } from '@/domain/errors';
import { listInvites } from '@/domain/invites';
import { artifactPathById, projectPath } from '@/domain/locate';
import { getProject } from '@/domain/projects';
import { listShareMembers } from '@/domain/sharing';
import { getCtx } from '@/runtime';
import { removeShareForm, revokeInviteForm, shareForm } from '@/web/actions';
import { Empty, Field, Page, PageHeader, Row, RowList, Section, SectionGrid, roleBadge } from '@/web/page';
import type { SessionUser } from '@/auth/sessions';
import { currentActor, fmtDate, orNotFound } from '@/web/session';
import { ActionForm, FormSelect } from '@/web/ui';
import { GroupGrantsSection, SourceBadge } from '@/web/group-grants';

const ROLES = ['viewer', 'commenter', 'editor', 'owner'].map((r) => ({ value: r, label: r[0].toUpperCase() + r.slice(1) }));

/** Sharing page body for a project or artifact. Routes sign the user in before the slug lookup (no existence probe while signed out). */
export async function SharePage({ type, id, user }: { type: 'project' | 'artifact'; id: string; user: SessionUser }) {
  const ctx = await getCtx();
  const actor = currentActor(user);
  const target = { type, id } as const;
  const members = await orNotFound(listShareMembers(ctx, actor, target));
  const { title, back, project } = type === 'project'
    ? await getProject(ctx, actor, id).then((p) => ({ title: p.name, back: projectPath(p.entity_slug, p.slug), project: null }))
    : await getArtifact(ctx, actor, { artifactId: id }).then(async ({ artifact: a }) => ({
      title: a.title,
      back: await artifactPathById(ctx, a.id),
      // project_id is null when the actor can't see the project, so the note never names a hidden project.
      project: a.project_id ? await getProject(ctx, actor, a.project_id) : null,
    }));
  // Only owners (and entity/instance admins) may manage; everyone else gets a read-only list.
  const invites = await listInvites(ctx, actor, { scope: type, id }).catch((e) => {
    if (e instanceof Forbidden) return null;
    throw e;
  });
  const canManage = invites !== null;
  const pending = invites?.filter((i) => !i.accepted_at) ?? [];
  const hidden = <><input type="hidden" name="type" value={type} /><input type="hidden" name="id" value={id} /></>;

  return (
    <Page>
      <PageHeader
        crumbs={[{ href: '/', label: 'Home' }, { href: back, label: title }, { label: 'Sharing' }]}
        title={<>Share “{title}”</>}
        description={type === 'project' ? 'Access applies to every artifact in this project.' : project ? (
          <>Access to this artifact only. Members of <Link className="underline" href={`${projectPath(project.entity_slug, project.slug)}/share`}>{project.name}</Link> also have access.</>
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
                      <ActionForm action={shareForm} className="flex items-center gap-2">
                        {hidden}
                        <input type="hidden" name="email" value={m.email} />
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
                        <span className="text-xs text-muted-foreground">{i.role} · expires {fmtDate(i.expires_at)}</span>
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
        </>
      )}
    </Page>
  );
}
