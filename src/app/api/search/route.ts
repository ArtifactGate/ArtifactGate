import { NextResponse } from 'next/server';
import { resolveEntity } from '@/domain/entities';
import { DomainError } from '@/domain/errors';
import { omniSearch } from '@/domain/search';
import { getCtx } from '@/runtime';
import { currentActor, optionalUser } from '@/web/session';

export async function GET(req: Request) {
  const user = await optionalUser();
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const q = (searchParams.get('q') ?? '').slice(0, 200);
  const entitySlug = searchParams.get('entity')?.trim() || undefined;
  const ctx = await getCtx();
  const actor = currentActor(user);

  let entityId: string | undefined;
  if (entitySlug) {
    try {
      entityId = (await resolveEntity(ctx, actor, entitySlug)).id;
    } catch (e) {
      if (e instanceof DomainError) {
        return NextResponse.json({ results: [] }, { headers: { 'cache-control': 'private, no-store' } });
      }
      throw e;
    }
  }

  const results = await omniSearch(ctx, actor, { q, entityId, limit: 20 });
  return NextResponse.json({ results }, { headers: { 'cache-control': 'private, no-store' } });
}
