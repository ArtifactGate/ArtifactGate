import { redirect } from 'next/navigation';
import { getArtifact } from '@/domain/artifacts';
import { artifactPathById } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { currentActor, orNotFound, requireUser } from '@/web/session';

/** Old /a/<id>[suffix] link → readable URL, after the same access check. Keeps the query string. */
export async function redirectLegacyArtifact(id: string, suffix: string, sp: Record<string, string | string[] | undefined>): Promise<never> {
  const qs = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => [k, x]))).toString();
  const tail = `${suffix}${qs ? `?${qs}` : ''}`;
  const user = await requireUser(`/a/${id}${tail}`);
  const ctx = await getCtx();
  await orNotFound(getArtifact(ctx, currentActor(user), { artifactId: id }));
  redirect(`${await artifactPathById(ctx, id)}${tail}`);
}
