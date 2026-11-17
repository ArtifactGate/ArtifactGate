import type { Metadata } from 'next';
import { KeyRoundIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { listApiTokens } from '@/auth/tokens';
import { listEntities } from '@/domain/entities';
import { getCtx } from '@/runtime';
import { createTokenForm, NONE, revokeTokenForm } from '@/web/actions';
import { AccountSettingsHeader, Empty, Field, Page, Section } from '@/web/page';
import { currentActor, fmtDate, isPast, requireUser } from '@/web/session';
import { ActionForm, FormSelect } from '@/web/ui';

export const metadata: Metadata = { title: 'Account settings · API tokens' };

export default async function TokensPage() {
  const user = await requireUser('/settings/tokens');
  const ctx = await getCtx();
  const actor = currentActor(user);
  const [tokens, entities] = await Promise.all([listApiTokens(ctx, actor), listEntities(ctx, actor)]);

  return (
    <Page>
      <AccountSettingsHeader active="tokens" user={user} />

      <Section
        title="New token"
        description={<>Personal tokens let your coding agents publish and read artifacts over MCP at <code className="font-mono">{ctx.config.appUrl}/mcp</code>.</>}
      >
        <ActionForm action={createTokenForm} className="grid gap-4 md:grid-cols-[1fr_10rem_12rem_auto] md:items-end">
          <Field label="Name" htmlFor="token-name"><Input id="token-name" name="name" required placeholder="e.g. laptop, Claude Code" /></Field>
          <Field label="Access" htmlFor="token-scope">
            <FormSelect id="token-scope" name="scope" defaultValue="write" options={[{ value: 'write', label: 'Read + write' }, { value: 'read', label: 'Read only' }]} />
          </Field>
          <Field label="Limit to entity" htmlFor="token-entity">
            <FormSelect id="token-entity" name="entityId" defaultValue={NONE} options={[{ value: NONE, label: 'All my entities' }, ...entities.map((e) => ({ value: e.id, label: e.name }))]} />
          </Field>
          <Button type="submit"><KeyRoundIcon />Create token</Button>
        </ActionForm>
      </Section>

      <Section title="Your tokens" flush>
        {tokens.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-(--card-spacing)">Name</TableHead>
                <TableHead>Access</TableHead>
                <TableHead>Limited to</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="pr-(--card-spacing)"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="pl-(--card-spacing) font-medium">{t.name}</TableCell>
                  <TableCell><Badge variant="outline">{t.scope === 'write' ? 'read + write' : 'read only'}</Badge></TableCell>
                  <TableCell className="text-muted-foreground">{t.projectName ? `Project ${t.projectName}` : t.entitySlug ? `Entity ${t.entitySlug}` : 'Everything'}</TableCell>
                  <TableCell className="text-muted-foreground">{t.lastUsedAt ? fmtDate(t.lastUsedAt) : 'Never'}</TableCell>
                  <TableCell className="text-muted-foreground">{fmtDate(t.createdAt)}</TableCell>
                  <TableCell className="pr-(--card-spacing) text-right">
                    {t.revokedAt ? <Badge variant="destructive">revoked</Badge>
                      : isPast(t.expiresAt) ? <Badge variant="secondary">expired</Badge>
                        : (
                          <ActionForm action={revokeTokenForm} confirm={{ title: `Revoke “${t.name}”?`, description: 'Agents using it stop working immediately.', action: 'Revoke' }}>
                            <input type="hidden" name="tokenId" value={t.id} />
                            <Button variant="ghost" size="sm" className="text-destructive" type="submit">Revoke</Button>
                          </ActionForm>
                        )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : <Empty>No tokens yet.</Empty>}
      </Section>
    </Page>
  );
}
