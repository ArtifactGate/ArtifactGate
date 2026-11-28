import { sql } from 'kysely';
import type { Ctx } from '@/domain/ctx';

/**
 * Waits until `settled` has finished or a statement in this database is blocked on a lock: the replacement for "sleep
 * and hope the call under test reached the lock by now". Postgres reports lock waits exactly (pg_stat_activity). MySQL
 * needs PROCESS for that, so there: the lock holder sits idle in its transaction, and a statement of our own user
 * still running in this database over three looks 25 ms apart is the blocked one. Gives up after `ms` (the caller's
 * assertions then decide).
 */
export async function untilBlockedOrDone(ctx: Ctx, settled: Promise<unknown>, ms = 5000): Promise<void> {
  let done = false;
  void settled.then(() => { done = true; }, () => { done = true; });
  const end = Date.now() + ms;
  let seen = '';
  let streak = 0;
  while (!done && Date.now() < end) {
    if (ctx.config.db.dialect === 'postgres') {
      const r = await sql<{ n: number }>`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(ctx.db);
      if (r.rows[0].n > 0) return;
    } else if (ctx.config.db.dialect === 'mysql') {
      const r = await sql<{ id: number; info: string | null }>`select id, info from information_schema.processlist where db = database() and command = 'Query' and id <> connection_id()`.execute(ctx.db);
      const now = r.rows.map((x) => `${x.id}:${x.info}`).sort().join('|');
      streak = now && now === seen ? streak + 1 : 0;
      seen = now;
      if (streak >= 2) return;
    } else {
      return; // SQLite: writers are serialized, nothing to wait for
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}
