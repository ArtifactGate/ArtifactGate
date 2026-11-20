import crypto from 'node:crypto';
import type { Ctx } from '@/domain/ctx';

export type IntegrityReport = {
  /** Distinct stored files referenced by any version. */
  checked: number;
  /** Referenced but absent from storage: the versions that use them can't be served or downloaded. */
  missing: { sha: string; versions: { artifactId: string; version: number; path: string }[] }[];
  /** Present but the bytes don't hash to their name (disk corruption, a hand edit). Only with `verifyHashes`. */
  corrupt: { sha: string; versions: { artifactId: string; version: number; path: string }[] }[];
};

/**
 * Checks that every file every version points at is in storage and (with `verifyHashes`, the default) still has
 * the content its sha256 name promises. Read-only; reads each distinct file once.
 */
export async function checkIntegrity(ctx: Ctx, opts: { verifyHashes?: boolean } = {}): Promise<IntegrityReport> {
  const verify = opts.verifyHashes ?? true;
  const shas = (await ctx.db.selectFrom('version_files').select('blob_sha256').distinct().execute()).map((r) => r.blob_sha256).sort();
  const missing: string[] = [];
  const corrupt: string[] = [];
  for (const sha of shas) {
    if (!verify) {
      if (!(await ctx.blobs.has(sha))) missing.push(sha);
      continue;
    }
    const bytes = await ctx.blobs.get(sha);
    if (!bytes) missing.push(sha);
    else if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha) corrupt.push(sha);
  }
  const usedBy = async (sha: string) => (await ctx.db.selectFrom('version_files as f').innerJoin('versions as v', 'v.id', 'f.version_id')
    .select(['v.artifact_id', 'v.number', 'f.path']).where('f.blob_sha256', '=', sha).orderBy('v.artifact_id').orderBy('v.number').execute())
    .map((r) => ({ artifactId: r.artifact_id, version: Number(r.number), path: r.path }));
  const withVersions = async (list: string[]) => {
    const out: IntegrityReport['missing'] = [];
    for (const sha of list) out.push({ sha, versions: await usedBy(sha) }); // one at a time: thousands won't flood the pool
    return out;
  };
  return { checked: shas.length, missing: await withVersions(missing), corrupt: await withVersions(corrupt) };
}
