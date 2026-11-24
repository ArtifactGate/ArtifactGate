import type { Ctx } from '@/domain/ctx';
import { count } from './telemetry';

/** Sliding-window counter. ponytail: in-memory per process (single replica); a shared store when scaled out. */
export function rateLimiter({ windowMs, max }: { windowMs: number; max: number }) {
  const hits = new Map<string, number[]>();
  const recent = (key: string, now: number) => (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  const wait = (r: number[], now: number) => Math.max(1, Math.ceil((r[0] + windowMs - now) / 1000));
  return {
    /** Counts a hit. Refused hits aren't counted. */
    hit(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
      const r = recent(key, now);
      if (r.length >= max) return (hits.set(key, r), { ok: false, retryAfterSec: wait(r, now) });
      if (hits.size > 50_000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
      hits.set(key, [...r, now]);
      return { ok: true };
    },
    /** Hits of `key` still inside the window. */
    count(key: string, now = Date.now()): number {
      return recent(key, now).length;
    },
    /** Seconds until `key` may hit again (0 = now), without counting. */
    check(key: string, now = Date.now()): number {
      const r = recent(key, now);
      return r.length >= max ? wait(r, now) : 0;
    },
  };
}

export const LIMITS = {
  mcpAuthFailPerIp: { windowMs: 60_000, max: 20 }, // bad bearer tokens per client IP (only with CLIENT_IP_HEADER)
  mcpPerToken: { windowMs: 60_000, max: 120 }, // MCP/CLI calls per API token
  publishPerUser: { windowMs: 60_000, max: 30 }, // publish + update + restore per user (MCP and web)
  downloadPerUser: { windowMs: 60_000, max: 30 }, // version downloads per user (each may build a ZIP in memory)
  diffPerUser: { windowMs: 60_000, max: 30 }, // MCP diff_versions per user (each reads and compares files)
  loginStartPerIp: { windowMs: 60_000, max: 20 },
  cliTokenPerIp: { windowMs: 60_000, max: 30 },
  oauthRegisterPerIp: { windowMs: 3600_000, max: 20 }, // OAuth dynamic client registrations per client IP (IPv6: per /64)
  oauthRegisterGlobal: { windowMs: 3600_000, max: 300 }, // and for the whole server (always on, also without CLIENT_IP_HEADER)
  publicViewPerIp: { windowMs: 60_000, max: 60 }, // public link page loads per client IP (only with CLIENT_IP_HEADER)
  oauthTokenPerIp: { windowMs: 60_000, max: 60 }, // OAuth token requests (code + refresh) per client IP // ag login code exchanges per client IP (each burns a row) // SSO sign-in starts per client IP (each writes a login attempt row)
} as const;

type Limits = { [K in keyof typeof LIMITS]: ReturnType<typeof rateLimiter> };
const byCtx = new WeakMap<Ctx, Limits>();

/** The limiters for one server context (one per process in production; fresh per test context). */
export function limitsFor(ctx: Ctx): Limits {
  let l = byCtx.get(ctx);
  if (!l) {
    l = Object.fromEntries(Object.entries(LIMITS).map(([k, v]) => {
      const r = rateLimiter(v);
      // Refusals are worth a metric (abuse, or limits set too low); keys (IPs, users) never leave the process.
      return [k, { ...r, hit: (key: string, now?: number) => { const res = r.hit(key, now); if (!res.ok) count('rateLimited', { limit: k }); return res; } }];
    })) as Limits;
    byCtx.set(ctx, l);
  }
  return l;
}

/** 429 with Retry-After. */
export const tooMany = (retryAfterSec: number) =>
  new Response(JSON.stringify({ error: 'rate limited' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': String(retryAfterSec) } });
