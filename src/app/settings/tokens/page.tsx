import type { Metadata } from 'next';
import { KeyRoundIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { canCreateTokens, listApiTokens } from '@/auth/tokens';
import { listEntities } from '@/domain/entities';
import { listProjects } from '@/domain/projects';
import { getCtx } from '@/runtime';
import { createTokenForm, NONE } from '@/web/actions';
import { AccountSettingsHeader, Field, Page, Section } from '@/web/page';
import { currentActor, requireUser } from '@/web/session';
import { TokenTable } from '@/web/token-table';
import { ActionForm, FormSelect } from '@/web/ui';

export const metadata: Metadata = { title: 'Account settings · API tokens' };

export default async function TokensPage() {
  const user = await requireUser('/settings/tokens');
  const ctx = await getCtx();
  const actor = currentActor(user);
  const [tokens, entities, allowed] = await Promise.all([listApiTokens(ctx, actor), listEntities(ctx, actor), canCreateTokens(ctx, user.userId)]);
  // "Limit to": everything, one entity, or one project the user can see (archived ones can't take new work).
  const limits = [{ value: NONE, label: 'Everything I can reach' }];
  for (const e of entities) {
    limits.push({ value: `e:${e.id}`, label: e.name });
    for (const p of (await listProjects(ctx, actor, e.id)).filter((x) => !x.archived_at)) limits.push({ value: `p:${p.id}`, label: `${e.name} / ${p.name}` });
  }

  return (
    <Page>
      <AccountSettingsHeader active="tokens" user={user} />

      <Section
        title="New token"
        description={<>Personal tokens let your coding agents publish and read artifacts over MCP at <code className="font-mono text-xs">{ctx.config.appUrl}/mcp</code>.</>}
      >
        {allowed ? (
          <ActionForm action={createTokenForm} className="grid gap-4 md:grid-cols-[1fr_10rem_12rem_auto] md:items-end">
            <Field label="Name" htmlFor="token-name"><Input id="token-name" name="name" required placeholder="e.g. laptop, Claude Code" /></Field>
            <Field label="Access" htmlFor="token-scope">
              <FormSelect id="token-scope" name="scope" defaultValue="write" options={[{ value: 'write', label: 'Read + write' }, { value: 'read', label: 'Read only' }]} />
            </Field>
            <Field label="Limit to" htmlFor="token-limit">
              <FormSelect id="token-limit" name="limit" defaultValue={NONE} options={limits} />
            </Field>
            <Button type="submit"><KeyRoundIcon />Create token</Button>
          </ActionForm>
        ) : (
          <p className="text-sm text-muted-foreground">An instance admin has turned off API tokens for your account. Ask them if you need one.</p>
        )}
      </Section>

      <Section title="Your tokens" flush>
        <TokenTable tokens={tokens} rotate />
      </Section>
    </Page>
  );
}
