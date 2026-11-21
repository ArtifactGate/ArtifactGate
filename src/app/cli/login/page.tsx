import type { Metadata } from 'next';
import { TerminalIcon } from 'lucide-react';
import { canCreateTokens } from '@/auth/tokens';
import { cliLoginName, parseCliLoginParams } from '@/auth/cli-login';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { getCtx } from '@/runtime';
import { cliLoginDecision } from '@/web/actions';
import { AuthCard, Field } from '@/web/page';
import { requireUser } from '@/web/session';
import { FormSelect } from '@/web/ui';

export const metadata: Metadata = { title: 'Sign in the ag CLI' };

/** `ag login` lands here: the signed-in user approves a token for the CLI waiting on this computer's loopback port. */
export default async function CliLoginPage({ searchParams }: PageProps<'/cli/login'>) {
  const sp = await searchParams;
  const p = parseCliLoginParams(sp);
  const query = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])));
  const user = await requireUser(`/cli/login?${query}`);
  if (!p) {
    return (
      <AuthCard title="Sign in the ag CLI" description="This link is incomplete.">
        <Alert variant="destructive"><AlertDescription>Run <code>ag login</code> again and use the link it opens.</AlertDescription></Alert>
      </AuthCard>
    );
  }
  const ctx = await getCtx();
  const allowed = await canCreateTokens(ctx, user.userId);
  const error = typeof sp.error === 'string' ? sp.error.slice(0, 200) : null;
  return (
    <AuthCard
      title="Sign in the ag CLI?"
      description={<>Creates an API token named <strong>{cliLoginName(p.name)}</strong> for {user.email}, valid 90 days. Approve only if you just ran <code>ag login</code> on this computer.</>}
    >
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {!allowed && <Alert variant="destructive"><AlertDescription>API tokens are turned off for your account. Ask an instance admin.</AlertDescription></Alert>}
      <form action={cliLoginDecision} className="grid gap-3">
        {Object.entries({ port: String(p.port), state: p.state, challenge: p.challenge, name: p.name }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <Field label="Access" htmlFor="cli-scope">
          <FormSelect id="cli-scope" name="scope" defaultValue="write" options={[{ value: 'write', label: 'Read and write (publish, comment)' }, { value: 'read', label: 'Read only' }]} />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" name="decision" value="deny" variant="outline" className="flex-1">Cancel</Button>
          <Button type="submit" name="decision" value="approve" className="flex-1" disabled={!allowed}><TerminalIcon aria-hidden="true" />Approve</Button>
        </div>
      </form>
    </AuthCard>
  );
}
