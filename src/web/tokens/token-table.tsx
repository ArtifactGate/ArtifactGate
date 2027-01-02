import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { listApiTokens } from '@/auth/tokens';
import { revokeTokenForm, rotateTokenForm } from '@/web/actions';
import { Empty } from '@/web/page';
import { fmtDate, isPast } from '@/web/session';
import { RotatedTokenProvider, RotateTokenButton } from '@/web/tokens/rotate-token';
import { ActionForm } from '@/web/ui';

type Row = Pick<Awaited<ReturnType<typeof listApiTokens>>[number], 'id' | 'name' | 'scope' | 'projectName' | 'lastUsedAt' | 'expiresAt' | 'revokedAt' | 'createdAt'> & { entitySlug?: string | null };

/** Token list with Revoke (and Rotate where `rotate`), shared by Account settings, the admin user page and service accounts. */
export function TokenTable({ tokens, rotate = false }: { tokens: Row[]; rotate?: boolean }) {
  if (!tokens.length) return <Empty>No tokens yet.</Empty>;
  const table = (
    <Table className="sm:min-w-[54rem]">
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead className="w-32">Access</TableHead>
          <TableHead className="w-44">Limited to</TableHead>
          <TableHead className="w-36">Last used</TableHead>
          <TableHead className="w-36">Created</TableHead>
          <TableHead className="w-40 text-right"><span className="sr-only">Actions</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {tokens.map((t) => (
          <TableRow key={t.id}>
            <TableCell className="truncate font-medium">{t.name}</TableCell>
            <TableCell><Badge variant="outline">{t.scope === 'write' ? 'read + write' : 'read only'}</Badge></TableCell>
            <TableCell data-label="Limited to" className="truncate text-muted-foreground">{t.projectName ? `Project ${t.projectName}` : t.entitySlug ? `Entity ${t.entitySlug}` : 'Everything'}</TableCell>
            <TableCell data-label="Last used" className="whitespace-nowrap tabular-nums text-muted-foreground">{t.lastUsedAt ? fmtDate(t.lastUsedAt) : 'Never'}</TableCell>
            <TableCell data-label="Created" className="whitespace-nowrap tabular-nums text-muted-foreground">{fmtDate(t.createdAt)}</TableCell>
            <TableCell className="text-right">
              {t.revokedAt ? <Badge variant="destructive">revoked</Badge>
                : isPast(t.expiresAt) ? <Badge variant="secondary">expired</Badge>
                  : (
                    <div className="flex justify-end gap-1">
                      {rotate && <RotateTokenButton tokenId={t.id} name={t.name} action={rotateTokenForm} />}
                      <ActionForm action={revokeTokenForm} confirm={{ title: `Revoke “${t.name}”?`, description: 'Agents using it stop working immediately.', action: 'Revoke' }}>
                        <input type="hidden" name="tokenId" value={t.id} />
                        <Button variant="ghost" size="sm" className="text-destructive" type="submit">Revoke</Button>
                      </ActionForm>
                    </div>
                  )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  // The new token outlives the row it was rotated from (that row turns "revoked" on refresh).
  return rotate ? <RotatedTokenProvider>{table}</RotatedTokenProvider> : table;
}
