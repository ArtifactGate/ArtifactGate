import type { Metadata } from 'next';
import Form from 'next/form';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { KeyRoundIcon, ScrollTextIcon, SearchIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { listEntities } from '@/domain/entities';
import { listUsers } from '@/domain/users';
import { getCtx } from '@/runtime';
import { createEntityForm, setUserStatusForm } from '@/web/actions';
import { Empty, Field, Page, PageHeader, Row, RowList, Section, SectionGrid } from '@/web/page';
import { currentActor, requireUser } from '@/web/session';
import { ActionForm } from '@/web/ui';

export const metadata: Metadata = { title: 'Admin' };

export default async function AdminPage({ searchParams }: PageProps<'/admin'>) {
  const user = await requireUser('/admin');
  if (!user.isInstanceAdmin) notFound();
  const ctx = await getCtx();
  const actor = currentActor(user);
  const { q } = await searchParams;
  const term = typeof q === 'string' ? q : '';
  const [users, entities] = await Promise.all([listUsers(ctx, actor, { q: term }), listEntities(ctx, actor)]);

  return (
    <Page>
      <PageHeader
        title="Instance admin"
        description="Users, entities, sign-in providers and the audit log for this ArtifactGate."
        actions={(
          <>
            <Button variant="outline" asChild><Link href="/admin/audit"><ScrollTextIcon />Audit log</Link></Button>
            <Button variant="outline" asChild><Link href="/admin/idps"><KeyRoundIcon />Sign-in providers</Link></Button>
          </>
        )}
      />

      <SectionGrid>
        <Section title="Entities" description="Organizations and teams hosted on this instance." flush>
          {entities.length ? (
            <RowList>
              {entities.map((e) => (
                <Row key={e.id}>
                  <div className="grid min-w-0">
                    <Link className="truncate font-medium hover:underline" href={`/e/${e.slug}`}>{e.name}</Link>
                    <span className="font-mono text-xs text-muted-foreground">{e.slug}</span>
                  </div>
                  <Button variant="outline" size="sm" asChild><Link href={`/e/${e.slug}/settings`}>Settings</Link></Button>
                </Row>
              ))}
            </RowList>
          ) : <Empty>No entities yet.</Empty>}
        </Section>

        <Section title="New entity" description="An organization or team that owns projects.">
          <ActionForm action={createEntityForm} className="grid gap-4">
            <Field label="Name" htmlFor="entity-name"><Input id="entity-name" name="name" required placeholder="Northwind" /></Field>
            <Field label="Slug" htmlFor="entity-slug" hint="Lowercase letters, digits and dashes. Used in URLs and by agents.">
              <Input id="entity-slug" name="slug" required pattern="[a-z0-9][a-z0-9\-]{0,62}" placeholder="northwind" />
            </Field>
            <Field label="First admin’s email" htmlFor="entity-admin"><Input id="entity-admin" type="email" name="adminEmail" required placeholder="lead@northwind.dev" /></Field>
            <div><Button type="submit">Create entity</Button></div>
          </ActionForm>
        </Section>
      </SectionGrid>

      <Section
        title="Users"
        flush
        stackAction
        action={(
          <Form action="/admin" role="search" className="flex gap-2">
            <Input key={term} type="search" name="q" defaultValue={term} placeholder="Search name or email" aria-label="Search users" className="sm:w-60" />
            <Button variant="outline" size="icon" type="submit" aria-label="Search"><SearchIcon /></Button>
          </Form>
        )}
      >
        {users.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead className="w-60">Status</TableHead>
                <TableHead className="w-28 text-right"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>
                    <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium"><Link className="truncate hover:underline" href={`/admin/users/${u.id}`}>{u.name}</Link>{u.isInstanceAdmin && <Badge>instance admin</Badge>}{!u.canCreateTokens && <Badge variant="outline">tokens off</Badge>}</div>
                    <div className="truncate text-xs text-muted-foreground">{u.email}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={u.status === 'active' ? 'secondary' : 'destructive'}>{u.status}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {u.id !== user.userId && (
                      <ActionForm
                        action={setUserStatusForm}
                        confirm={u.status === 'active' ? { title: `Deactivate ${u.email}?`, description: 'They are signed out everywhere and their tokens stop working.', action: 'Deactivate' } : undefined}
                      >
                        <input type="hidden" name="userId" value={u.id} />
                        <input type="hidden" name="status" value={u.status === 'active' ? 'deactivated' : 'active'} />
                        <Button variant="ghost" size="sm" className={u.status === 'active' ? 'text-destructive' : undefined} type="submit">
                          {u.status === 'active' ? 'Deactivate' : 'Reactivate'}
                        </Button>
                      </ActionForm>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : <Empty>No users match.</Empty>}
      </Section>
    </Page>
  );
}
