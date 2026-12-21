import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { GrantScope } from '@/db/types';
import type { Actor, Ctx } from '@/domain/ctx';
import { groupGrantRoles, listGroupGrants } from '@/domain/group-grants';
import { createGroupGrantForm, deleteGroupGrantForm, setGroupGrantRoleForm } from '../actions';
import { Empty, Field, Row, RowList, Section } from '../page';
import { fmtDate } from '../session';
import { ActionForm, FormSelect } from '../ui';

const label = (r: string) => r[0].toUpperCase() + r.slice(1);

/** "Google groups" section for an entity, project or artifact. Render only when group sync is configured and the actor may manage. */
export async function GroupGrantsSection({ ctx, actor, scope, targetId }: { ctx: Ctx; actor: Actor; scope: GrantScope; targetId: string }) {
  const grants = await listGroupGrants(ctx, actor, { scope, id: targetId });
  const roles = groupGrantRoles(scope).map((r) => ({ value: r, label: label(r) }));
  return (
    <Section
      title="Google groups"
      description={`Members who sign in with Google get access, starting as ${roles[0].label.toLowerCase()}; raise a group’s role below. Synced every ${ctx.config.groupSyncIntervalMin} minutes.`}
      flush
      footer={(
        <ActionForm action={createGroupGrantForm} className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <input type="hidden" name="scope" value={scope} />
          <input type="hidden" name="targetId" value={targetId} />
          <Field label="Group email" htmlFor={`group-${scope}`}><Input id={`group-${scope}`} type="email" name="groupEmail" required placeholder="team@yourco.com" /></Field>
          <Button type="submit">Add group</Button>
        </ActionForm>
      )}
    >
      {grants.length ? (
        <RowList>
          {grants.map((g) => (
            <Row key={g.id}>
              <div className="grid min-w-0">
                <span className="truncate font-medium">{g.groupEmail}</span>
                {g.lastError
                  ? <span className="text-xs text-destructive">Last sync failed: {g.lastError} (access kept as it was)</span>
                  : <span className="text-xs text-muted-foreground">{g.memberCount} member{g.memberCount === 1 ? '' : 's'} · {g.lastSyncedAt ? `synced ${fmtDate(g.lastSyncedAt)}` : 'not synced yet'}</span>}
              </div>
              <div className="flex items-center gap-2">
                <ActionForm action={setGroupGrantRoleForm} className="flex items-center gap-2">
                  <input type="hidden" name="grantId" value={g.id} />
                  <FormSelect name="role" defaultValue={g.role} options={roles} className="h-8 w-32" ariaLabel={`Role for ${g.groupEmail}`} />
                  <Button variant="outline" type="submit">Save</Button>
                </ActionForm>
                <ActionForm
                  action={deleteGroupGrantForm}
                  confirm={{ title: `Remove ${g.groupEmail}?`, description: 'People who only had access through this group lose it. Access given to them directly stays.', action: 'Remove' }}
                >
                  <input type="hidden" name="grantId" value={g.id} />
                  <Button variant="ghost" size="sm" className="text-destructive" type="submit">Remove</Button>
                </ActionForm>
              </div>
            </Row>
          ))}
        </RowList>
      ) : <Empty>No groups yet.</Empty>}
    </Section>
  );
}

/** Badge for a membership that came from a group or a linked domain (direct/invite rows get none). */
export function SourceBadge({ source }: { source: string }) {
  if (source.startsWith('group:')) return <Badge variant="outline">via group</Badge>;
  if (source === 'domain') return <Badge variant="outline">via domain</Badge>;
  if (source === 'service') return <Badge variant="outline">service account</Badge>;
  return null;
}
