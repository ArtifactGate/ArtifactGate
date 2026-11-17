import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { listEntityMembers, resolveEntity } from '@/domain/entities';
import { listInvites } from '@/domain/invites';
import { getCtx } from '@/runtime';
import { inviteMemberForm, removeMemberForm, revokeInviteForm, setMemberRoleForm, updateEntityForm } from '@/web/actions';
import { Field, Page, PageHeader, Row, RowList, Section } from '@/web/page';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { ActionForm, FormSelect } from '@/web/ui';

export const metadata: Metadata = { title: 'Entity settings' };

const ENTITY_ROLES = [{ value: 'member', label: 'Member' }, { value: 'admin', label: 'Admin' }];

export default async function EntitySettingsPage({ params }: PageProps<'/e/[entity]/settings'>) {
  const { entity: slug } = await params;
  const user = await requireUser(`/e/${slug}/settings`);
  const ctx = await getCtx();
  const actor = currentActor(user);
  const e = await orNotFound(resolveEntity(ctx, actor, slug));
  if (e.role !== 'admin') notFound();
  const members = await listEntityMembers(ctx, actor, e.id);
  const invites = (await listInvites(ctx, actor, { scope: 'entity', id: e.id })).filter((i) => !i.accepted_at);

  return (
    <Page>
      <PageHeader crumbs={[{ href: '/', label: 'Home' }, { href: `/e/${e.slug}`, label: e.slug }, { label: 'Settings' }]} title={`${e.name} settings`} />

      <Section title="Members" description="Admins manage members and see every project." flush>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-(--card-spacing)">Member</TableHead>
              <TableHead>Role</TableHead>
              <TableHead className="pr-(--card-spacing)"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((m) => (
              <TableRow key={m.userId}>
                <TableCell className="pl-(--card-spacing)">
                  <div className="font-medium">{m.name}</div>
                  <div className="text-muted-foreground">{m.email}</div>
                </TableCell>
                <TableCell>
                  <ActionForm action={setMemberRoleForm} className="flex items-center gap-2">
                    <input type="hidden" name="entityId" value={e.id} />
                    <input type="hidden" name="userId" value={m.userId} />
                    <FormSelect name="role" defaultValue={m.role} options={ENTITY_ROLES} className="w-28" ariaLabel={`Role for ${m.email}`} />
                    <Button variant="outline" size="sm" type="submit">Save</Button>
                  </ActionForm>
                </TableCell>
                <TableCell className="pr-(--card-spacing) text-right">
                  <ActionForm
                    action={removeMemberForm}
                    confirm={{ title: `Remove ${m.email}?`, description: `They lose access to ${e.name}. Projects they own there become editable only.`, action: 'Remove' }}
                  >
                    <input type="hidden" name="entityId" value={e.id} />
                    <input type="hidden" name="userId" value={m.userId} />
                    <Button variant="ghost" size="sm" className="text-destructive" type="submit">Remove</Button>
                  </ActionForm>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      <div className="grid items-start gap-6 md:grid-cols-2">
        <Section title="Add a member" description="People with an account are added right away; anyone else gets an invite link." flush>
          <div className="px-(--card-spacing) py-4">
            <ActionForm action={inviteMemberForm} className="grid gap-4 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
              <input type="hidden" name="entityId" value={e.id} />
              <Field label="Email" htmlFor="invite-email"><Input id="invite-email" type="email" name="email" required placeholder="name@company.com" /></Field>
              <Field label="Role" htmlFor="invite-role"><FormSelect id="invite-role" name="role" defaultValue="member" options={ENTITY_ROLES} /></Field>
              <Button type="submit">Add</Button>
            </ActionForm>
          </div>
          {invites.length > 0 && (
            <RowList>
              {invites.map((i) => (
                <Row key={i.id} className="border-t">
                  <div className="grid min-w-0">
                    <span className="truncate">{i.email}</span>
                    <span className="text-sm text-muted-foreground">Pending · {i.role} · expires {fmtDate(i.expires_at)}</span>
                  </div>
                  <ActionForm action={revokeInviteForm}>
                    <input type="hidden" name="inviteId" value={i.id} />
                    <Button variant="ghost" size="sm" className="text-destructive" type="submit">Revoke</Button>
                  </ActionForm>
                </Row>
              ))}
            </RowList>
          )}
        </Section>

        <Section title="General">
          <ActionForm action={updateEntityForm} className="grid gap-4">
            <input type="hidden" name="entityId" value={e.id} />
            <Field label="Name" htmlFor="entity-name"><Input id="entity-name" name="name" required defaultValue={e.name} /></Field>
            <div className="flex items-center gap-2">
              <Checkbox id="external" name="allowExternalSharing" defaultChecked={e.allowExternalSharing} />
              <Label htmlFor="external" className="font-normal">Allow sharing with people outside this entity</Label>
            </div>
            <div><Button type="submit">Save settings</Button></div>
          </ActionForm>
        </Section>
      </div>
    </Page>
  );
}
