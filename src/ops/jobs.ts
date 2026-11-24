import crypto from 'node:crypto';
import type { Ctx } from '@/domain/ctx';
import { insertIfAbsent } from '@/db/portable';

/** This process, as a lease holder (hostname + pid would collide across containers; a random id can't). */
export const REPLICA_ID = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;

/**
 * Runs `fn` if no replica ran job `name` in the last `everyMs` and none is running it now; true = this replica ran it.
 * Every replica calls this on its own timer: the claim is one conditional UPDATE on `job_runs`, so of replicas ticking
 * at the same moment exactly one wins. `leaseMs` bounds a crashed run: past it, the job is free again. A run that
 * throws still counts as finished (the next interval retries; no tight retry loop across replicas).
 */
export async function runOnce(
  ctx: Ctx, name: string, opts: { everyMs: number; leaseMs: number; holder?: string; now?: () => number },
  fn: () => Promise<void>,
): Promise<boolean> {
  const now = opts.now ?? Date.now;
  const holder = opts.holder ?? REPLICA_ID;
  await insertIfAbsent(ctx.db, ctx.db.insertInto('job_runs').values({ name, holder: null, lease_until: null, last_started_at: null, last_finished_at: null }), ['name']);
  const t = now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const claimed = await ctx.db.updateTable('job_runs')
    .set({ holder, lease_until: iso(t + opts.leaseMs), last_started_at: iso(t) })
    .where('name', '=', name)
    .where((eb) => eb.or([eb('lease_until', 'is', null), eb('lease_until', '<', iso(t))]))
    .where((eb) => eb.or([eb('last_finished_at', 'is', null), eb('last_finished_at', '<=', iso(t - opts.everyMs))]))
    .executeTakeFirst();
  if (Number(claimed.numUpdatedRows) !== 1) return false;
  try {
    await fn();
  } finally {
    await ctx.db.updateTable('job_runs').set({ holder: null, lease_until: null, last_finished_at: iso(now()) })
      .where('name', '=', name).where('holder', '=', holder).execute();
  }
  return true;
}
