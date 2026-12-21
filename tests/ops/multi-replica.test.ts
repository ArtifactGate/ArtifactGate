import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '@/domain/ctx';
import { attempt, clearAttempts, passwordLogin } from '@/auth/password-login';
import { loadConfig } from '@/config';
import { runGc } from '@/jobs/gc';
import { runOnce } from '@/ops/jobs';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => { ({ ctx, cleanup } = await testCtx({ rateLimitStore: 'database' })); });
afterEach(async () => cleanup());

const HOUR = 3600_000;

describe('background jobs across replicas (job_runs lease)', () => {
  it('replicas ticking together: exactly one runs the job; nobody again until the interval has passed', async () => {
    let runs = 0;
    const job = async () => { runs++; await new Promise((r) => setTimeout(r, 20)); };
    const at = (t: number) => ({ everyMs: HOUR, leaseMs: 6 * HOUR, now: () => t });
    const won = await Promise.all(['a', 'b', 'c', 'd'].map((holder) => runOnce(ctx, 'gc', { ...at(1_000_000), holder }, job)));
    expect(won.filter(Boolean)).toHaveLength(1);
    expect(runs).toBe(1);
    expect(await runOnce(ctx, 'gc', { ...at(1_000_000 + HOUR - 1), holder: 'b' }, job)).toBe(false);
    expect(await runOnce(ctx, 'gc', { ...at(1_000_000 + HOUR + 100), holder: 'b' }, job)).toBe(true);
    expect(runs).toBe(2);
  });

  it('a replica that died mid-run frees the job once its lease passes; a failing run still counts as done', async () => {
    const opts = (t: number, holder: string) => ({ everyMs: HOUR, leaseMs: 2 * HOUR, now: () => t, holder });
    // "a" claims, then "dies": simulate by claiming and never finishing.
    await ctx.db.insertInto('job_runs').values({ name: 'sync', holder: 'a', lease_until: new Date(10 * HOUR).toISOString(), last_started_at: new Date(8 * HOUR).toISOString(), last_finished_at: null }).execute();
    expect(await runOnce(ctx, 'sync', opts(9 * HOUR, 'b'), async () => {})).toBe(false); // still leased
    await expect(runOnce(ctx, 'sync', opts(10 * HOUR + 1, 'b'), async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    const row = await ctx.db.selectFrom('job_runs').selectAll().where('name', '=', 'sync').executeTakeFirstOrThrow();
    expect(row).toMatchObject({ holder: null, lease_until: null });
    expect(await runOnce(ctx, 'sync', opts(10 * HOUR + 2, 'c'), async () => {})).toBe(false); // ran (and failed) just now
  });
});

describe('sign-in throttle shared through the database', () => {
  it('a concurrent burst and the attempts after it evaluate at most 5 in total; a success clears the key', async () => {
    // A burst may be refused whole (each attempt sees the others' hits and takes its own back): over-refused, never over-allowed.
    const burst = await Promise.all(Array.from({ length: 20 }, () => attempt(ctx, ['email:x@y.z'])));
    let evaluated = burst.filter(Boolean).length;
    for (let i = 0; i < 10; i++) if (await attempt(ctx, ['email:x@y.z'])) evaluated++;
    expect(evaluated).toBe(5);
    expect(await attempt(ctx, ['email:x@y.z'])).toBe(false);
    const other = { ...ctx }; // another replica sees the same lock
    expect(await attempt(other, ['email:x@y.z'])).toBe(false);
    await clearAttempts(ctx, ['email:x@y.z']);
    expect(await attempt(other, ['email:x@y.z'])).toBe(true);
  });

  it('a locked key counts nothing on the other keys of the attempt; wrong passwords lock the account on every replica', async () => {
    for (let i = 0; i < 5; i++) await attempt(ctx, ['ip:1.2.3.4']);
    expect(await attempt(ctx, ['email:a@b.c', 'ip:1.2.3.4'])).toBe(false);
    expect(await ctx.db.selectFrom('rate_hits').select('id').where('bucket', '=', 'signin:email:a@b.c').execute()).toEqual([]);

    await seed(ctx.db).user('pw');
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await passwordLogin({ ...ctx }, { email: 'pw@x.com', password: 'wrong wrong wrong', ip: null }));
    expect(results.at(-1)).toEqual({ refused: 'locked' });
  });

  it('GC prunes old rate hits; RATE_LIMIT_STORE is validated', async () => {
    await ctx.db.insertInto('rate_hits').values({ id: 'old', bucket: 'x:k', at: Date.now() - 3 * HOUR }).execute();
    await runGc(ctx);
    expect(await ctx.db.selectFrom('rate_hits').select('id').where('id', '=', 'old').execute()).toEqual([]);
    const base = { APP_URL: 'http://localhost:3000', CONTENT_DOMAIN: 'c.localhost', APP_SECRET: 'x'.repeat(32), DB_DIALECT: 'sqlite', DATABASE_URL: 'file:x.db', STORAGE_PATH: './b' };
    expect(loadConfig(base).rateLimitStore).toBe('memory');
    expect(loadConfig({ ...base, RATE_LIMIT_STORE: 'database' }).rateLimitStore).toBe('database');
    expect(() => loadConfig({ ...base, RATE_LIMIT_STORE: 'redis' })).toThrow(/RATE_LIMIT_STORE/);
  });
});
