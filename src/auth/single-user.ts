import net from 'node:net';
import os from 'node:os';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { ensureUser } from '@/domain/users';
import { createSession } from './sessions';

/**
 * Single-user mode (`SINGLE_USER_EMAIL`, local installs): no sign-in page, the one local account is signed in
 * automatically. "No password" must not mean "anyone who reaches the port" or "any website you visit", so a sign-in
 * happens only when all of these hold:
 *
 * 1. Config (src/config.ts): APP_URL is localhost / 127.0.0.1 / [::1], and no proxy (CLIENT_IP_HEADER) is set.
 * 2. The request's Host is APP_URL's host: a website that rebinds its DNS name to 127.0.0.1 sends its own name.
 * 3. The port is not reachable from this machine's other addresses (`exposedOn`): `next start` and `next dev`
 *    listen on 0.0.0.0 unless told `-H 127.0.0.1`, and the app can't see how it was started, so it checks.
 *    It probes `PORT` too when set: with `docker run -p 8080:3000` (APP_URL :8080) nothing listens on 8080 inside the
 *    container while the server answers on 3000 on the container's own address, which Docker forwards to anyone.
 *
 * What it hands out is a normal session cookie (SameSite=Lax), so cross-site requests stay unauthenticated and
 * server actions keep their origin check. MCP and `ag` still use tokens (`ag login` approves in the browser).
 */
export type SingleUserRefusal = 'single_user_host' | 'single_user_exposed' | 'single_user_inactive';

export async function singleUserSignIn(
  ctx: Ctx, host: string | null, exposed = exposedOn, listenPort = process.env.PORT,
): Promise<{ cookieValue: string; expiresAt: string } | { refused: SingleUserRefusal }> {
  const email = ctx.config.singleUserEmail;
  if (!email) throw new Error('single-user mode is off');
  const app = new URL(ctx.config.appUrl);
  if (host !== app.host) return { refused: 'single_user_host' };
  const ports = new Set([Number(app.port || (app.protocol === 'https:' ? 443 : 80))]);
  if (listenPort && Number.isInteger(Number(listenPort))) ports.add(Number(listenPort));
  const address = (await Promise.all([...ports].map((p) => exposed(p)))).find((a) => a !== null) ?? null;
  if (address) {
    ctx.log.error({ address }, 'single-user sign-in refused: the server is reachable from other machines; start it with -H 127.0.0.1 (or HOSTNAME=127.0.0.1 for the standalone server)');
    return { refused: 'single_user_exposed' };
  }
  const user = await ensureUser(ctx, SYSTEM, { email, name: email.split('@')[0], instanceAdmin: true });
  const row = await ctx.db.selectFrom('users').select('status').where('id', '=', user.id).executeTakeFirstOrThrow();
  if (row.status !== 'active') return { refused: 'single_user_inactive' };
  return createSession(ctx, user.id);
}

const cached = new Map<number, { at: number; result: Promise<string | null> }>();
const RECHECK_MS = 60_000;

/** The first non-loopback address of this machine where `port` accepts connections, else null. Cached for a minute. */
export function exposedOn(port: number, addresses = externalAddresses(), connect = canConnect): Promise<string | null> {
  const hit = cached.get(port);
  if (hit && Date.now() - hit.at < RECHECK_MS) return hit.result;
  const result = (async () => {
    const hits = await Promise.all(addresses.map(async (a) => ((await connect(a, port)) ? a : null)));
    return hits.find((h) => h !== null) ?? null;
  })();
  cached.set(port, { at: Date.now(), result });
  return result;
}
export const forgetExposure = () => { cached.clear(); };

function externalAddresses(): string[] {
  return Object.values(os.networkInterfaces()).flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && !i.internal && !(i.family === 'IPv6' && i.address.startsWith('fe80')))
    .map((i) => i.address);
}

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 500 });
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}
