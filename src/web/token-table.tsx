import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { listApiTokens } from '@/auth/tokens';
import { revokeTokenForm } from '@/web/actions';
import { Empty } from '@/web/page';
import { fmtDate, isPast } from '@/web/session';
import { ActionForm } from '@/web/ui';

/** Token list with Revoke, shared by Account settings and the admin user page. */
export function TokenTable({ tokens }: { tokens: Awaited<ReturnType<typeof listApiTokens>> }) {
  return tokens.length ? (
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
  ) : <Empty>No tokens yet.</Empty>;
}
