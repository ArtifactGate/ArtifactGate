import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { NotFound } from '@/domain/errors';
import { createInvite } from '@/domain/invites';
import { initials, loadShare, memberEditable } from '@/web/share/share-data';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['o', 'v', 'stranger']) await s.user(u);
  await s.entity('e1', 'o');
  await s.member('e1', 'o');
  await s.project('p1', 'e1', 'o');
  await s.share('project', 'p1', 'o', 'owner');
  await s.share('project', 'p1', 'v', 'viewer');
});
afterEach(async () => cleanup());

describe('share data', () => {
  it('memberEditable: never yourself, group/domain rows, or without manage rights', () => {
    expect(memberEditable({ userId: 'a', source: 'direct' }, 'me', true)).toBe(true);
    expect(memberEditable({ userId: 'a', source: 'invite' }, 'me', true)).toBe(true);
    expect(memberEditable({ userId: 'me', source: 'direct' }, 'me', true)).toBe(false);
    expect(memberEditable({ userId: 'a', source: 'group:g1' }, 'me', true)).toBe(false);
    expect(memberEditable({ userId: 'a', source: 'domain' }, 'me', true)).toBe(false);
    expect(memberEditable({ userId: 'a', source: 'direct' }, 'me', false)).toBe(false);
  });

  it('initials', () => {
    expect(initials('Dana Lee')).toBe('DL');
    expect(initials('dev')).toBe('D');
    expect(initials('Ana María de la Cruz')).toBe('AM');
    expect(initials('  ')).toBe('?');
  });

  it('owner can manage and sees pending invites; viewer gets a read-only list; strangers NotFound', async () => {
    await createInvite(ctx, { userId: 'o' }, { email: 'new@else.com', scope: 'project', targetId: 'p1', role: 'viewer' });
    const owner = await loadShare(ctx, { userId: 'o' }, { type: 'project', id: 'p1' });
    expect(owner.canManage).toBe(true);
    expect(owner.pending.map((i) => i.email)).toEqual(['new@else.com']);
    expect(owner.members.map((m) => m.userId).sort()).toEqual(['o', 'v']);
    expect(owner.title).toBe('p1');

    const viewer = await loadShare(ctx, { userId: 'v' }, { type: 'project', id: 'p1' });
    expect(viewer).toMatchObject({ canManage: false, pending: [], groups: null });
    expect(viewer.members).toHaveLength(2);

    await expect(loadShare(ctx, { userId: 'stranger' }, { type: 'project', id: 'p1' })).rejects.toBeInstanceOf(NotFound);
  });
});
