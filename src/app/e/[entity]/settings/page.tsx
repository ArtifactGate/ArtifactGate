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
import { createServiceAccountForm, createServiceTokenForm, NONE, setServiceActiveForm, deleteTagForm, inviteMemberForm, linkDomainForm, unlinkDomainForm, mergeTagsForm, removeMemberForm, renameTagForm, revokeInviteForm, setMemberRoleForm, updateEntityForm } from '@/web/actions';
import { Empty, Field, Page, PageHeader, Row, RowList, Section, SectionGrid, EntitySettingsTabs } from '@/web/page';
import { currentActor, fmtDate, isPast, orNotFound, requireUser } from '@/web/session';
import { ActionForm, CopyButton, FormSelect } from '@/web/ui';
import { Badge } from '@/components/ui/badge';
import { listServiceAccounts } from '@/domain/service-accounts';
import { listProjects } from '@/domain/projects';
import { TokenTable } from '@/web/tokens/token-table';
import { GroupGrantsSection, SourceBadge } from '@/web/share/group-grants';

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
  const services = await listServiceAccounts(ctx, actor, e.id);
  const projects = (await listProjects(ctx, actor, e.id)).filter((p) => !p.archived_at);

  return (
    <Page>
      <PageHeader crumbs={[{ href: '/', label: 'Home' }, { href: `/e/${e.slug}`, label: e.slug }, { label: 'Settings' }]} title={`${e.name} settings`} />
      <EntitySettingsTabs slug={e.slug} active="settings" />

      <Section title="Members" description="Admins manage members and see every project." flush>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead className="w-60">Role</TableHead>
              <TableHead className="w-28 text-right"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((m) => (
              <TableRow key={m.userId}>
                <TableCell>
                  <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium"><span className="truncate">{m.name}</span><SourceBadge source={m.source} /></div>
                  <div className="truncate text-xs text-muted-foreground">{m.email}</div>
                </TableCell>
                <TableCell>
                  <ActionForm action={setMemberRoleForm} className="flex items-center gap-2">
                    <input type="hidden" name="entityId" value={e.id} />
                    <input type="hidden" name="userId" value={m.userId} />
                    <FormSelect name="role" defaultValue={m.role} options={ENTITY_ROLES} className="w-32" ariaLabel={`Role for ${m.email}`} />
                    <Button variant="outline" type="submit">Save</Button>
                  </ActionForm>
                </TableCell>
                <TableCell className="text-right">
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

      <SectionGrid>
        <Section
          title="Add a member"
          description="People with an account are added right away; anyone else gets an invite link."
          flushFooter
          footer={invites.length > 0 ? (
            <RowList>
              {invites.map((i) => (
                <Row key={i.id}>
                  <div className="grid min-w-0">
                    <span className="truncate font-medium">{i.email}</span>
                    <span className="text-xs text-muted-foreground">{isPast(i.expires_at) ? `Expired · ${i.role} ·` : `Pending · ${i.role} · expires`} {fmtDate(i.expires_at)}</span>
                  </div>
                  <ActionForm action={revokeInviteForm}>
                    <input type="hidden" name="inviteId" value={i.id} />
                    <Button variant="ghost" size="sm" className="text-destructive" type="submit">Revoke</Button>
                  </ActionForm>
                </Row>
              ))}
            </RowList>
          ) : undefined}
        >
          <ActionForm action={inviteMemberForm} className="grid gap-4 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
            <input type="hidden" name="entityId" value={e.id} />
            <Field label="Email" htmlFor="invite-email"><Input id="invite-email" type="email" name="email" required placeholder="name@company.com" /></Field>
            <Field label="Role" htmlFor="invite-role"><FormSelect id="invite-role" name="role" defaultValue="member" options={ENTITY_ROLES} /></Field>
            <Button type="submit">Add</Button>
          </ActionForm>
        </Section>

        <Section title="General" description="Display name, external sharing, public links and watermark for this entity.">
          <ActionForm action={updateEntityForm} className="grid gap-4">
            <input type="hidden" name="entityId" value={e.id} />
            <Field label="Name" htmlFor="entity-name"><Input id="entity-name" name="name" required defaultValue={e.name} /></Field>
            <div className="flex items-center gap-2">
              <Checkbox id="external" name="allowExternalSharing" defaultChecked={e.allowExternalSharing} />
              <Label htmlFor="external" className="font-normal">Allow sharing with people outside this entity</Label>
            </div>
            <div className="grid gap-1">
              <div className="flex items-center gap-2">
                <Checkbox id="public-links" name="allowPublicLinks" defaultChecked={e.allowPublicLinks} />
                <Label htmlFor="public-links" className="font-normal">Allow public links (anyone with the link can view, no sign-in)</Label>
              </div>
              <p className="pl-6 text-xs text-muted-foreground">Turning this off deletes every public link in this entity.</p>
            </div>
            <div className="grid gap-1">
              <div className="flex items-center gap-2">
                <Checkbox id="watermark" name="watermark" defaultChecked={e.watermark} />
                <Label htmlFor="watermark" className="font-normal">Watermark artifacts with the viewer&apos;s name and email</Label>
              </div>
              <p className="pl-6 text-xs text-muted-foreground">Screenshots and printouts then show who viewed them. A deterrent: it can be cropped out. Public links carry no watermark.</p>
            </div>
            <div><Button type="submit">Save settings</Button></div>
          </ActionForm>
        </Section>
      </SectionGrid>

      {google && (
        <SectionGrid>
          <GroupGrantsSection ctx={ctx} actor={actor} scope="entity" targetId={e.id} />
          <Section
            title="Linked domains"
            description={user.isInstanceAdmin
              ? 'People whose Google Workspace account is on a linked domain join as members when they sign in.'
              : 'People whose Google Workspace account is on these domains join as members when they sign in. Only instance admins can change this.'}
            flush
            footer={user.isInstanceAdmin ? (
              <ActionForm action={linkDomainForm} className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
                <input type="hidden" name="entityId" value={e.id} />
                <Field label="Domain" htmlFor="link-domain"><Input id="link-domain" name="domain" required placeholder="yourco.com" /></Field>
                <Button type="submit">Link domain</Button>
              </ActionForm>
            ) : undefined}
          >
            {domains.length ? (
              <RowList>
                {domains.map((d) => (
                  <Row key={d}>
                    <span className="truncate font-medium">{d}</span>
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
          </Section>
        </SectionGrid>
      )}

      <Section
        title="Service accounts"
        description="Accounts for CI, bots and shared agents: they act only through API tokens, so access doesn't depend on one person. Share projects with a service account's address like with a person."
      >
        <div className="grid gap-6">
          {services.map((svc) => (
            <div key={svc.id} className="grid gap-3 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="grid min-w-0">
                  <span className="flex items-center gap-2 font-medium">{svc.name}{svc.status !== 'active' && <Badge variant="outline">deactivated</Badge>}</span>
                  <span className="flex items-center gap-1 text-xs text-muted-foreground"><code className="truncate font-mono">{svc.email}</code><CopyButton text={svc.email} label="Copy address" /></span>
                </div>
                <ActionForm
                  action={setServiceActiveForm}
                  {...(svc.status === 'active' && { confirm: { title: `Deactivate ${svc.name}?`, description: 'Its tokens are revoked at once. You can reactivate it and create new tokens later.', action: 'Deactivate' } })}
                >
                  <input type="hidden" name="serviceId" value={svc.id} />
                  <input type="hidden" name="active" value={svc.status === 'active' ? '0' : '1'} />
                  <Button variant="ghost" size="sm" className={svc.status === 'active' ? 'text-destructive' : undefined} type="submit">{svc.status === 'active' ? 'Deactivate' : 'Reactivate'}</Button>
                </ActionForm>
              </div>
              {svc.tokens.length > 0 && <div className="overflow-x-auto"><TokenTable tokens={svc.tokens} rotate /></div>}
              {svc.status === 'active' && (
                <ActionForm action={createServiceTokenForm} className="grid gap-3 md:grid-cols-[1fr_9rem_12rem_auto] md:items-end">
                  <input type="hidden" name="serviceId" value={svc.id} />
                  <Field label="Token name" htmlFor={`svc-tok-${svc.id}`}><Input id={`svc-tok-${svc.id}`} name="name" required placeholder="e.g. github-actions" /></Field>
                  <Field label="Access" htmlFor={`svc-scope-${svc.id}`}>
                    <FormSelect id={`svc-scope-${svc.id}`} name="scope" defaultValue="write" options={[{ value: 'write', label: 'Read + write' }, { value: 'read', label: 'Read only' }]} />
                  </Field>
                  <Field label="Limit to" htmlFor={`svc-proj-${svc.id}`}>
                    <FormSelect id={`svc-proj-${svc.id}`} name="projectId" defaultValue={NONE} options={[{ value: NONE, label: `All of ${e.name}` }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
                  </Field>
                  <Button variant="outline" type="submit">Create token</Button>
                </ActionForm>
              )}
            </div>
          ))}
          <ActionForm action={createServiceAccountForm} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="entityId" value={e.id} />
            <Field label="New service account" htmlFor="svc-name"><Input id="svc-name" name="name" required maxLength={80} placeholder="e.g. CI bot" className="w-64" /></Field>
            <Button type="submit">Create</Button>
          </ActionForm>
        </div>
      </Section>

      <Section title="Tags" description="Rename, merge or delete this entity's tags. Members create tags by typing them on a project or artifact." flush>
        {tags.length ? (
          <RowList>
            {tags.map((t) => (
              <Row key={t.id}>
                <ActionForm action={renameTagForm} className="flex min-w-0 items-center gap-2">
                  <input type="hidden" name="tagId" value={t.id} />
                  <Input name="name" defaultValue={t.name} required maxLength={40} aria-label={`Rename ${t.name}`} className="h-8 w-44" />
                  <Button variant="outline" type="submit">Rename</Button>
                  <span className="whitespace-nowrap text-xs text-muted-foreground">{t.projectCount} project{t.projectCount === 1 ? '' : 's'} · {t.artifactCount} artifact{t.artifactCount === 1 ? '' : 's'}</span>
                </ActionForm>
                <div className="flex items-center gap-2">
                  {tags.length > 1 && (
                    <ActionForm action={mergeTagsForm} className="flex items-center gap-2">
                      <input type="hidden" name="fromId" value={t.id} />
                      <FormSelect name="intoId" defaultValue={tags.find((x) => x.id !== t.id)!.id} options={tags.filter((x) => x.id !== t.id).map((x) => ({ value: x.id, label: x.name }))} className="h-8 w-36" ariaLabel={`Merge ${t.name} into`} />
                      <Button variant="outline" type="submit">Merge into</Button>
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
