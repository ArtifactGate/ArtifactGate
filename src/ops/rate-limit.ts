import crypto from 'node:crypto';
import type { Ctx } from '@/domain/ctx';
import { count } from './telemetry';

export type Hit = { ok: true } | { ok: false; retryAfterSec: number };

/** A sliding-window limit. Async because the shared store (several replicas) is the database. */
export interface Limiter {
  /** Counts a hit. Refused hits aren't counted. */
  hit(key: string, now?: number): Promise<Hit>;
  /** Hits of `key` still inside the window. */
  count(key: string, now?: number): Promise<number>;
  /** Seconds until `key` may hit again (0 = now), without counting. */
  check(key: string, now?: number): Promise<number>;
  /** Forgets every hit of `key`. */
  clear(key: string): Promise<void>;
  /** Takes back the newest hit of `key`. */
  undo(key: string): Promise<void>;
}

/**
 * In-process sliding window (one replica). Everything is counted synchronously when called, before the returned
 * promise settles: N concurrent callers can never all pass a check that only lets `max` through.
 */
export function rateLimiter({ windowMs, max }: { windowMs: number; max: number }): Limiter {
  const hits = new Map<string, number[]>();
  const recent = (key: string, now: number) => (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  const wait = (r: number[], now: number) => Math.max(1, Math.ceil((r[0] + windowMs - now) / 1000));
  return {
    hit: (key, now = Date.now()) => {
      const r = recent(key, now);
      if (r.length >= max) return (hits.set(key, r), Promise.resolve({ ok: false as const, retryAfterSec: wait(r, now) }));
      if (hits.size > 50_000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
      hits.set(key, [...r, now]);
      return Promise.resolve({ ok: true as const });
    },
    count: (key, now = Date.now()) => Promise.resolve(recent(key, now).length),
    check: (key, now = Date.now()) => {
      const r = recent(key, now);
      return Promise.resolve(r.length >= max ? wait(r, now) : 0);
    },
    clear: (key) => (hits.delete(key), Promise.resolve()),
    undo: (key) => {
      const r = hits.get(key);
      if (r?.length) r.pop();
      return Promise.resolve();
    },
  };
}

/**
 * The same window shared by every replica, in `rate_hits` (RATE_LIMIT_STORE=database). A hit is written first and
 * counted after (each statement commits on its own): of N concurrent callers at most `max` see a count within the
 * limit, so a burst is over-refused rather than over-allowed. A refused hit is deleted again.
 */
export function dbRateLimiter(ctx: Ctx, name: string, { windowMs, max }: { windowMs: number; max: number }): Limiter {
  const bucket = (key: string) => `${name}:${key}`;
  const inWindow = (key: string, now: number) => ctx.db.selectFrom('rate_hits').where('bucket', '=', bucket(key)).where('at', '>', now - windowMs);
  const n = async (key: string, now: number) => Number((await inWindow(key, now).select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
  const waitFor = async (key: string, now: number) => {
    const oldest = await inWindow(key, now).select((eb) => eb.fn.min('at').as('t')).executeTakeFirst();
    return Math.max(1, Math.ceil((Number(oldest?.t ?? now) + windowMs - now) / 1000));
  };
  return {
    async hit(key, now = Date.now()) {
      if ((await n(key, now)) >= max) return { ok: false, retryAfterSec: await waitFor(key, now) }; // cheap early no
      const id = crypto.randomUUID();
      await ctx.db.insertInto('rate_hits').values({ id, bucket: bucket(key), at: now }).execute();
      if ((await n(key, now)) <= max) return { ok: true };
      await ctx.db.deleteFrom('rate_hits').where('id', '=', id).execute();
      return { ok: false, retryAfterSec: await waitFor(key, now) };
    },
    count: (key, now = Date.now()) => n(key, now),
    async check(key, now = Date.now()) {
      return (await n(key, now)) >= max ? waitFor(key, now) : 0;
    },
    async clear(key) {
      await ctx.db.deleteFrom('rate_hits').where('bucket', '=', bucket(key)).execute();
    },
    async undo(key) {
      const newest = await ctx.db.selectFrom('rate_hits').select('id').where('bucket', '=', bucket(key)).orderBy('at', 'desc').orderBy('id').limit(1).executeTakeFirst();
      if (newest) await ctx.db.deleteFrom('rate_hits').where('id', '=', newest.id).execute();
    },
  };
}

/** GC: hits older than the longest window are never counted again. */
export async function pruneRateHits(ctx: Ctx, now = Date.now()): Promise<void> {
  await ctx.db.deleteFrom('rate_hits').where('at', '<', now - 2 * 3600_000).execute();
}

export const LIMITS = {
  mcpAuthFailPerIp: { windowMs: 60_000, max: 20 }, // bad bearer tokens per client IP (only with CLIENT_IP_HEADER)
  mcpPerToken: { windowMs: 60_000, max: 120 }, // MCP/CLI calls per API token
  publishPerUser: { windowMs: 60_000, max: 30 }, // publish + update + restore per user (MCP and web)
  downloadPerUser: { windowMs: 60_000, max: 30 }, // version downloads per user (each may build a ZIP in memory)
  diffPerUser: { windowMs: 60_000, max: 30 }, // MCP diff_versions per user (each reads and compares files)
  loginStartPerIp: { windowMs: 60_000, max: 20 }, // SSO sign-in starts per client IP (each writes a login attempt row)
  cliTokenPerIp: { windowMs: 60_000, max: 30 }, // ag login code exchanges per client IP (each burns a row)
  oauthRegisterPerIp: { windowMs: 3600_000, max: 20 }, // OAuth dynamic client registrations per client IP (IPv6: per /64)
  oauthRegisterGlobal: { windowMs: 3600_000, max: 300 }, // and for the whole server (always on, also without CLIENT_IP_HEADER)
  publicViewPerIp: { windowMs: 60_000, max: 60 }, // public link page loads per client IP (only with CLIENT_IP_HEADER)
  oauthTokenPerIp: { windowMs: 60_000, max: 60 }, // OAuth token requests (code + refresh) per client IP
  resetPerEmail: { windowMs: 3600_000, max: 3 }, // password reset requests per (email, IP), or per email without a client IP
  resetPerEmailCeiling: { windowMs: 3600_000, max: 10 }, // and per email whatever the IP (mailbox flooding)
  resetPerIp: { windowMs: 3600_000, max: 10 }, // and per client IP
} as const;

type Limits = { [K in keyof typeof LIMITS]: Limiter };
const byCtx = new WeakMap<Ctx, Limits>();

/** The limiters for one server context (one per process in production; fresh per test context). */
export function limitsFor(ctx: Ctx): Limits {
  let l = byCtx.get(ctx);
  if (!l) {
    l = Object.fromEntries(Object.entries(LIMITS).map(([k, v]) => {
      const r = ctx.config.rateLimitStore === 'database' ? dbRateLimiter(ctx, k, v) : rateLimiter(v);
      // Refusals are worth a metric (abuse, or limits set too low); keys (IPs, users) never leave the process.
      return [k, { ...r, hit: async (key: string, now?: number) => { const res = await r.hit(key, now); if (!res.ok) count('rateLimited', { limit: k }); return res; } }];
    })) as Limits;
    byCtx.set(ctx, l);
  }
  return l;
}

/** 429 with Retry-After. */
export const tooMany = (retryAfterSec: number) =>
  new Response(JSON.stringify({ error: 'rate limited' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': String(retryAfterSec) } });
