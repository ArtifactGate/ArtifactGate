import type { Metadata } from 'next';
import { PlugIcon } from 'lucide-react';
import { canCreateTokens } from '@/auth/tokens';
import { parseAuthorizeRequest } from '@/auth/oauth';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { getCtx } from '@/runtime';
import { oauthDecision } from '@/web/actions';
import { AuthCard, Field } from '@/web/page';
import { requireUser } from '@/web/session';
import { FormSelect } from '@/web/ui';

export const metadata: Metadata = { title: 'Connect an app' };

/** OAuth consent for MCP clients (Claude, Cursor, …): an app that registered itself asks to act as the user. */
export default async function OAuthAuthorizePage({ searchParams }: PageProps<'/oauth/authorize'>) {
  const sp = await searchParams;
  const query = Object.fromEntries(Object.entries(sp).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])));
  const user = await requireUser(`/oauth/authorize?${new URLSearchParams(query)}`);
  const ctx = await getCtx();
  const parsed = await parseAuthorizeRequest(ctx, query);
  if ('fatal' in parsed) {
    return (
      <AuthCard title="Can't connect this app" description="The sign-in request is not valid.">
        <Alert variant="destructive"><AlertDescription>{parsed.fatal}</AlertDescription></Alert>
      </AuthCard>
    );
  }
  const r = parsed.ok;
  const dest = new URL(r.redirectUri);
  const where = dest.protocol === 'http:' || dest.protocol === 'https:' ? dest.host : `${dest.protocol}//`;
  const allowed = await canCreateTokens(ctx, user.userId);
  return (
    <AuthCard
      title={`Connect “${r.clientName}”?`}
      description={<>It will act as <strong>{user.email}</strong> through MCP: everything you can see, and with write access, publish and comment. The name is chosen by the app itself; approve only if you just connected an agent.</>}
    >
      <div className="rounded-md border bg-muted/50 p-3 text-sm">
        Sign-in result goes to <strong className="break-all">{where}</strong>
        {dest.protocol === 'http:' && <span className="text-muted-foreground"> (an app on this computer)</span>}
        {r.appScheme && <span className="text-muted-foreground"> (opens the “{r.appScheme}” app on this computer)</span>}
      </div>
      {!allowed && <Alert variant="destructive"><AlertDescription>API tokens are turned off for your account. Ask an instance admin.</AlertDescription></Alert>}
      <form action={oauthDecision} className="grid gap-3">
        {Object.entries(query).map(([k, v]) => <input key={k} type="hidden" name={`q_${k}`} value={v} />)}
        <Field label="Access" htmlFor="oauth-scope">
          <FormSelect id="oauth-scope" name="scope" defaultValue={r.scope} options={[{ value: 'write', label: 'Read and write (publish, comment)' }, { value: 'read', label: 'Read only' }].filter((o) => r.scope === 'write' || o.value === 'read')} />
        </Field>
        <p className="text-xs text-muted-foreground">Access renews itself while the app is used (up to 30 days idle). Disconnect any time under Account settings › API tokens.</p>
        <div className="flex gap-2">
          <Button type="submit" name="decision" value="deny" variant="outline" className="flex-1">Cancel</Button>
          <Button type="submit" name="decision" value="approve" className="flex-1" disabled={!allowed}><PlugIcon aria-hidden="true" />Connect</Button>
        </div>
      </form>
    </AuthCard>
  );
}
