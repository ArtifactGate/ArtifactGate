import { importPKCS8, SignJWT } from 'jose';
import type { Config } from '@/config';
import type { Ctx } from '@/domain/ctx';

/*
 * Admin SDK Directory API, read-only group calls. Free on every Workspace / Cloud Identity edition (the Cloud Identity
 * transitive-membership API is paid, so nesting is expanded here). Auth: service account with domain-wide delegation
 * impersonating an admin. Only hard-coded Google hosts are called; bodies are read with a byte cap.
 */

/** `id` = the Google account / group id; for users it equals the OIDC `sub` of their Google sign-in. */
export type DirectoryMember = { id?: string; email: string; type: 'USER' | 'GROUP' | 'CUSTOMER'; status?: string };
export interface Directory {
  groupExists(group: string): Promise<boolean>;
  /** `member` = account id (OIDC sub) or email. `quick` = one attempt, no retries (sign-in path). */
  hasMember(group: string, member: string, opts?: { quick?: boolean }): Promise<boolean>;
  listMembers(group: string): Promise<DirectoryMember[]>;
}

export class DirectoryError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
    this.name = 'DirectoryError';
  }
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://admin.googleapis.com/admin/directory/v1';
const SCOPE = 'https://www.googleapis.com/auth/admin.directory.group.readonly';
const MAX_DEPTH = 10;

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await reader.cancel().catch(() => {});
      throw new DirectoryError(`response larger than ${max} bytes`);
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** Worth retrying: network failures / timeouts (fetch throws TypeError, AbortSignal.timeout a TimeoutError), 429 and 5xx. */
const transient = (e: unknown) => e instanceof DirectoryError
  ? e.status === 429 || (e.status !== undefined && e.status >= 500)
  : e instanceof TypeError || (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError'));
const isNetwork = (e: unknown) => !(e instanceof DirectoryError) && transient(e);

export function createDirectory(
  cfg: NonNullable<Config['google']>, fetchImpl: typeof fetch = fetch, opts: { retryBaseMs?: number; maxBodyBytes?: number } = {},
): Directory {
  const base = opts.retryBaseMs ?? 1000;
  const cap = opts.maxBodyBytes ?? 5 * 1024 * 1024;
  let token: { value: string; until: number } | null = null;

  /** 3 attempts, 1 s × 2^n between them; only network errors, 429 and 5xx are retried (retry-backoff.md §1). */
  async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        if (attempt >= attempts - 1 || !transient(e)) throw isNetwork(e) ? new DirectoryError(`Directory API unreachable: ${(e as Error).message}`) : e;
        await new Promise((r) => setTimeout(r, base * 2 ** attempt));
      }
    }
  }

  async function call(url: string, init: RequestInit = {}): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(30_000) });
    const text = await readCapped(res, cap);
    let json: Record<string, unknown> = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* non-JSON error page */ }
    if (!res.ok && res.status !== 404) {
      const msg = (json.error as { message?: string } | undefined)?.message ?? (typeof json.error_description === 'string' ? json.error_description : text.slice(0, 200));
      throw new DirectoryError(`Directory API ${res.status}: ${msg}`, res.status);
    }
    return { status: res.status, json };
  }

  async function accessToken(): Promise<string> {
    if (token && Date.now() < token.until) return token.value;
    const key = await importPKCS8(cfg.privateKey, 'RS256');
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(cfg.clientEmail).setSubject(cfg.adminSubject).setAudience(TOKEN_URL)
      .setIssuedAt().setExpirationTime('1h').sign(key);
    const { status, json } = await withRetry(() => call(TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    }));
    if (status !== 200 || typeof json.access_token !== 'string') throw new DirectoryError('Google token request failed', status);
    const ttl = typeof json.expires_in === 'number' ? json.expires_in : 3600;
    token = { value: json.access_token, until: Date.now() + (ttl - 300) * 1000 }; // refresh 5 min early
    return token.value;
  }

  const get = (path: string, attempts = 3) => withRetry(async () => call(`${API}${path}`, { headers: { authorization: `Bearer ${await accessToken()}` } }), attempts);
  const seg = encodeURIComponent;

  return {
    async groupExists(group) {
      return (await get(`/groups/${seg(group)}`)).status !== 404;
    },
    async hasMember(group, member, opts = {}) {
      const r = await get(`/groups/${seg(group)}/hasMember/${seg(member)}`, opts.quick ? 1 : 3);
      if (r.status === 404) throw new DirectoryError(`group ${group} not found`, 404);
      return r.json.isMember === true;
    },
    async listMembers(group) {
      const out: DirectoryMember[] = [];
      let page: string | undefined;
      do {
        const r = await get(`/groups/${seg(group)}/members?maxResults=200${page ? `&pageToken=${seg(page)}` : ''}`);
        if (r.status === 404) throw new DirectoryError(`group ${group} not found`, 404);
        out.push(...((r.json.members as DirectoryMember[] | undefined) ?? []));
        page = typeof r.json.nextPageToken === 'string' ? r.json.nextPageToken : undefined;
      } while (page);
      return out;
    },
  };
}

/** Active users in a group as account id → email, nested groups included (cycle-safe, depth ≤ 10). CUSTOMER (whole-domain) members are skipped. */
export async function expandGroup(dir: Directory, group: string): Promise<Map<string, string>> {
  const users = new Map<string, string>();
  const seen = new Set<string>();
  const walk = async (g: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) throw new DirectoryError(`group nesting deeper than ${MAX_DEPTH} under ${group}`);
    const key = g.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    for (const m of await dir.listMembers(key)) {
      if (m.type === 'USER' && (!m.status || m.status === 'ACTIVE') && m.id) users.set(m.id, (m.email ?? '').toLowerCase());
      else if (m.type === 'GROUP' && m.email) await walk(m.email, depth + 1);
    }
  };
  await walk(group, 0);
  return users;
}

const cache = new WeakMap<object, Directory>();
/** ctx.directory (tests) → client from config (one per config object) → null when group sync isn't configured. */
export function getDirectory(ctx: Ctx): Directory | null {
  if (ctx.directory) return ctx.directory;
  if (!ctx.config.google) return null;
  let d = cache.get(ctx.config);
  if (!d) cache.set(ctx.config, (d = createDirectory(ctx.config.google)));
  return d;
}
