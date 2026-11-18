import { createHmac } from 'node:crypto';
import type { Ctx } from '@/domain/ctx';
import { hashPassword, PepperMissingError, pepperFor } from './passwords';

const fingerprint = (pepper: string) => createHmac('sha256', pepper).update('artifactgate-pepper-check').digest('hex');
// Per database handle: `${version}:${fingerprint}` already compared against that database.
const checkedByDb = new WeakMap<object, Set<string>>();

/**
 * Fails closed when the configured pepper for `version` differs from the one first used with it (a mistyped or rotated
 * pepper without a version bump would otherwise just look like everyone's password being wrong).
 * The first use of a version records its fingerprint.
 */
export async function checkPepper(ctx: Ctx, version: number): Promise<void> {
  const fp = fingerprint(pepperFor(ctx.config, version));
  const key = `${version}:${fp}`;
  let checked = checkedByDb.get(ctx.db);
  if (!checked) checkedByDb.set(ctx.db, (checked = new Set()));
  if (checked.has(key)) return;
  await ctx.db.insertInto('password_peppers').values({ version, fingerprint: fp, created_at: new Date().toISOString() })
    .onConflict((oc) => oc.column('version').doNothing()).execute();
  const row = await ctx.db.selectFrom('password_peppers').select('fingerprint').where('version', '=', version).executeTakeFirstOrThrow();
  if (row.fingerprint !== fp) throw new PepperMissingError(version, true);
  checked.add(key);
}

/** hashPassword with the current pepper, after checking it. */
export async function hashWithCheckedPepper(ctx: Ctx, pw: string) {
  if (ctx.config.password) await checkPepper(ctx, ctx.config.password.version);
  return hashPassword(ctx.config, pw);
}
