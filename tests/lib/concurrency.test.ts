import { describe, expect, it } from 'vitest';
import { mapLimit } from '@/lib/concurrency';

describe('mapLimit', () => {
  it('keeps order, never runs more than the limit at once, and passes errors through', async () => {
    let live = 0;
    let peak = 0;
    const out = await mapLimit([...Array(50).keys()], 4, async (n) => {
      peak = Math.max(peak, ++live);
      await new Promise((r) => setImmediate(r));
      live--;
      return n * 2;
    });
    expect(out).toEqual([...Array(50).keys()].map((n) => n * 2));
    expect(peak).toBe(4);
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
    await expect(mapLimit([1, 2], 2, async (n) => { if (n === 2) throw new Error('boom'); return n; })).rejects.toThrow('boom');
  });
});
