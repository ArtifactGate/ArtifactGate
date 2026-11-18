import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { listEntityMembers, resolveEntity } from '@/domain/entities';
import { listInvites } from '@/domain/invites';
import { listTags } from '@/domain/tags';
import { listDomains } from '@/domain/entity-domains';
import { getCtx } from '@/runtime';
import { deleteTagForm, inviteMemberForm, linkDomainForm, unlinkDomainForm, mergeTagsForm, removeMemberForm, renameTagForm, revokeInviteForm, setMemberRoleForm, updateEntityForm } from '@/web/actions';
import { Empty, Field, Page, PageHeader, Row, RowList, Section, EntitySettingsTabs } from '@/web/page';
import { currentActor, fmtDate, orNotFound, requireUser } from '@/web/session';
import { ActionForm, FormSelect } from '@/web/ui';
import { GroupGrantsSection, SourceBadge } from '@/web/group-grants';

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
  const tags = await listTags(ctx, actor, e.id, { includeUnused: true });
  const google = !!ctx.config.google;
  const domains = google ? await listDomains(ctx, actor, e.id) : [];

  return (
    <Page>
      <PageHeader crumbs={[{ href: '/', label: 'Home' }, { href: `/e/${e.slug}`, label: e.slug }, { label: 'Settings' }]} title={`${e.name} settings`} />
      <EntitySettingsTabs slug={e.slug} active="settings" />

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
                  <div className="flex items-center gap-2 font-medium">{m.name}<SourceBadge source={m.source} /></div>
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

      {google && (
        <div className="grid items-start gap-6 md:grid-cols-2">
          <GroupGrantsSection ctx={ctx} actor={actor} scope="entity" targetId={e.id} />
          <Section
            title="Linked domains"
            description={user.isInstanceAdmin
              ? 'People whose Google Workspace account is on a linked domain join as members when they sign in.'
              : 'People whose Google Workspace account is on these domains join as members when they sign in. Only instance admins can change this.'}
            flush
          >
            {domains.length ? (
              <RowList>
                {domains.map((d) => (
                  <Row key={d}>
                    <span className="font-medium">{d}</span>
                    {user.isInstanceAdmin && (
                      <ActionForm action={unlinkDomainForm} confirm={{ title: `Unlink ${d}?`, description: 'Members who joined through this domain are removed. Members added directly stay.', action: 'Unlink' }}>
                        <input type="hidden" name="entityId" value={e.id} />
                        <input type="hidden" name="domain" value={d} />
                        <Button variant="ghost" size="sm" className="text-destructive" type="submit">Unlink</Button>
                      </ActionForm>
                    )}
                  </Row>
                ))}
              </RowList>
            ) : <Empty>No linked domains.</Empty>}
            {user.isInstanceAdmin && (
              <div className="border-t px-(--card-spacing) py-4">
                <ActionForm action={linkDomainForm} className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
                  <input type="hidden" name="entityId" value={e.id} />
                  <Field label="Domain" htmlFor="link-domain"><Input id="link-domain" name="domain" required placeholder="yourco.com" /></Field>
                  <Button type="submit">Link domain</Button>
                </ActionForm>
              </div>
            )}
          </Section>
        </div>
      )}

      <Section title="Tags" description="Rename, merge or delete this entity's tags. Members create tags by typing them on a project or artifact." flush>
        {tags.length ? (
          <RowList>
            {tags.map((t) => (
              <Row key={t.id}>
                <ActionForm action={renameTagForm} className="flex min-w-0 items-center gap-2">
                  <input type="hidden" name="tagId" value={t.id} />
                  <Input name="name" defaultValue={t.name} required maxLength={40} aria-label={`Rename ${t.name}`} className="h-8 w-44" />
                  <Button variant="outline" size="sm" type="submit">Rename</Button>
                  <span className="whitespace-nowrap text-sm text-muted-foreground">{t.projectCount} project{t.projectCount === 1 ? '' : 's'} · {t.artifactCount} artifact{t.artifactCount === 1 ? '' : 's'}</span>
                </ActionForm>
                <div className="flex items-center gap-2">
                  {tags.length > 1 && (
                    <ActionForm action={mergeTagsForm} className="flex items-center gap-2">
                      <input type="hidden" name="fromId" value={t.id} />
                      <FormSelect name="intoId" defaultValue={tags.find((x) => x.id !== t.id)!.id} options={tags.filter((x) => x.id !== t.id).map((x) => ({ value: x.id, label: x.name }))} className="h-8 w-36" ariaLabel={`Merge ${t.name} into`} />
                      <Button variant="outline" size="sm" type="submit">Merge into</Button>
                    </ActionForm>
                  )}
                  <ActionForm action={deleteTagForm} confirm={{ title: `Delete the tag “${t.name}”?`, description: 'It is removed from every project and artifact. Nothing else is deleted.', action: 'Delete tag' }}>
                    <input type="hidden" name="tagId" value={t.id} />
                    <Button variant="ghost" size="sm" className="text-destructive" type="submit">Delete</Button>
                  </ActionForm>
                </div>
              </Row>
            ))}
          </RowList>
        ) : <Empty>No tags yet.</Empty>}
      </Section>
    </Page>
  );
}
