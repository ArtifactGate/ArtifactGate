import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Transaction } from 'kysely';
import { NextRequest } from 'next/server';
import type { DB } from '@/db/types';
import { testCtx, seed } from '../helpers/seed';
import { startStubIdp, type StubIdp } from '../helpers/stub-idp';
import { admitLogin } from '@/auth/admission';
import { createIdp } from '@/auth/idps';
import { beginLogin } from '@/auth/oidc';
import { createSession, getSessionUser } from '@/auth/sessions';
import { createInvite } from '@/domain/invites';
import { SYSTEM } from '@/domain/ctx';
import { ensureUser } from '@/domain/users';
import type { Ctx } from '@/domain/ctx';
import type { LoginClaims } from '@/auth/oidc';

let cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });

const ISS = 'https://idp.example.com/';
const setup = async (over = {}) => {
  const t = await testCtx(over); cleanups.push(t.cleanup);
  const s = seed(t.ctx.db);
  await s.user('boss', { admin: true });
  await s.entity('acme', 'boss');
  await s.member('acme', 'boss', 'admin');
  await s.project('p1', 'acme', 'boss');
  for (const [id, issuer] of [['idp1', ISS], ['idp2', 'https://other.example.com']]) {
    await t.ctx.db.insertInto('identity_providers').values({ id, kind: 'oidc', name: id, issuer, client_id: 'c', client_secret_enc: 'x', enabled: 1, created_at: new Date().toISOString() }).execute();
  }
  return { ctx: t.ctx, s };
};
const claims = (o: Partial<LoginClaims> = {}): LoginClaims => ({ iss: ISS, sub: 'sub-1', email: 'Bob@X.com', emailVerified: true, ...o });
const bind = (ctx: Ctx, userId: string, iss = ISS, sub = 'sub-1') =>
  ctx.db.insertInto('identities').values({ id: `${iss}${sub}`, user_id: userId, provider_id: 'idp1', issuer: iss, subject: sub, email: 'x', created_at: new Date().toISOString() }).execute();
const identities = (ctx: Ctx) => ctx.db.selectFrom('identities').selectAll().execute();
const audits = (ctx: Ctx, action: string) => ctx.db.selectFrom('audit_events').selectAll().where('action', '=', action).execute();
const invite = (ctx: Ctx, email = 'bob@x.com', scope: 'entity' | 'project' = 'entity') =>
  createInvite(ctx, { userId: 'boss' }, { email, scope, targetId: scope === 'entity' ? 'acme' : 'p1', role: scope === 'entity' ? 'member' : 'viewer' });

function raceAfterQueryCtx(ctx: Ctx, targetQuery: number, onRace: () => Promise<void>): Ctx {
  let active = true;
  let queries = 0;
  let fired = false;
  const racedDb = ctx.db.withPlugin({
    transformQuery: (args) => args.node,
    transformResult: async (args) => {
      if (active && ++queries === targetQuery && !fired) {
        fired = true;
        await onRace();
      }
      return args.result;
    },
  });
  const fakeDb = new Proxy(ctx.db, {
    get(target, prop, receiver) {
      if (prop === 'transaction') {
        return () => {
          if (!active) return target.transaction();
          // Attempt 0 runs on autocommitting racedDb (modeling Postgres READ COMMITTED per-statement snapshots)
          // while firing onRace() immediately after the target query completes.
          return {
            execute: async <T>(fn: (trx: Transaction<DB>) => Promise<T>): Promise<T> => {
              try {
                return await fn(racedDb as unknown as Transaction<DB>);
              } finally {
                active = false;
              }
            },
          };
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...ctx, db: fakeDb };
}

describe('admitLogin', () => {
  it('rule 1: known (iss, sub) -> its user; deactivated -> inactive', async () => {
    const { ctx, s } = await setup();
    await s.user('bob');
    await bind(ctx, 'bob');
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: undefined, emailVerified: false }) })).toEqual({ userId: 'bob' });
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims(), linkUserId: 'bob' })).toEqual({ userId: 'bob' });
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', 'bob').execute();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ refused: 'inactive' });
    // issuer is matched exactly: without the trailing slash it is a different identity
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ iss: 'https://idp.example.com' }) })).toEqual({ refused: 'link_required' });
  });

  it('rule 2: linkUserId binds a new identity to that user and audits', async () => {
    const { ctx, s } = await setup();
    await s.user('bob');
    expect(await admitLogin(ctx, { idpId: 'idp2', claims: claims({ iss: 'https://other.example.com', email: 'else@y.com', emailVerified: false }), linkUserId: 'bob' })).toEqual({ userId: 'bob' });
    expect(await identities(ctx)).toMatchObject([{ user_id: 'bob', provider_id: 'idp2', issuer: 'https://other.example.com', subject: 'sub-1' }]);
    expect(await audits(ctx, 'identity.linked')).toHaveLength(1);
    await ctx.db.updateTable('users').set({ status: 'deactivated' }).where('id', '=', 'bob').execute();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ sub: 'other' }), linkUserId: 'bob' })).toEqual({ refused: 'inactive' });
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ sub: 'other' }), linkUserId: 'ghost' })).toEqual({ refused: 'denied' });
    expect(await identities(ctx)).toHaveLength(1);
  });

  it('linking an identity owned by another user -> denied', async () => {
    const { ctx, s } = await setup();
    await s.user('bob');
    await s.user('eve');
    await bind(ctx, 'bob');
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims(), linkUserId: 'eve' })).toEqual({ refused: 'denied' });
    expect(await identities(ctx)).toMatchObject([{ user_id: 'bob' }]);
  });

  it('rule 3: unverified or missing email -> denied; unverified email with pending invite -> denied', async () => {
    const { ctx } = await setup();
    await invite(ctx);
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ emailVerified: false }) })).toEqual({ refused: 'denied' });
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: undefined }) })).toEqual({ refused: 'denied' });
    expect(await ctx.db.selectFrom('users').select('id').where('email', '=', 'bob@x.com').execute()).toHaveLength(0);
    // Two refusals (no SQL order between them): the unverified one carries the email, the missing one doesn't.
    const refused = await audits(ctx, 'login.refused');
    expect(refused).toHaveLength(2);
    const r = refused.find((a) => JSON.parse(a.metadata).email !== null)!;
    expect(r.actor_type).toBe('system');
    expect(JSON.parse(r.metadata)).toMatchObject({ reason: 'denied', issuer: ISS, email: 'bob@x.com' });
  });

  it('rule 4: existing user with that email -> link_required, never auto-linked', async () => {
    const { ctx } = await setup();
    // pre-provisioned but neither admin, member nor invited
    await ctx.db.insertInto('users').values({ id: 'bob', email: 'bob@x.com', name: 'bob', status: 'active', is_instance_admin: 0, created_at: new Date().toISOString() }).execute();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ refused: 'link_required' });
    expect(await identities(ctx)).toHaveLength(0);
  });

  it('rule 4: CLI-provisioned user with no identity (admin, member or invited) binds on first verified login', async () => {
    const { ctx, s } = await setup();
    await ensureUser(ctx, SYSTEM, { email: 'bob@x.com', instanceAdmin: true }); // pnpm admin create-admin
    const r = await admitLogin(ctx, { idpId: 'idp1', claims: claims() });
    if (!('userId' in r)) throw new Error(`refused: ${r.refused}`);
    expect(await identities(ctx)).toMatchObject([{ user_id: r.userId, issuer: ISS, subject: 'sub-1' }]);
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual(r); // now rule 1
    const linked = await ctx.db.selectFrom('audit_events').select(['target_id', 'metadata']).where('action', '=', 'identity.linked').execute();
    expect(linked).toHaveLength(1); // the bind is audited once (rule 1 afterwards adds nothing)
    expect(linked[0].target_id).toBe(r.userId);
    expect(JSON.parse(linked[0].metadata!)).toMatchObject({ via: 'first_sign_in', issuer: ISS });

    await s.user('carl'); await s.member('acme', 'carl', 'admin'); // pnpm admin create-entity --admin-email
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ sub: 'c', email: 'carl@x.com' }) })).toEqual({ userId: 'carl' });

    await s.user('dan'); await invite(ctx, 'dan@x.com');
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ sub: 'd', email: 'dan@x.com' }) })).toEqual({ userId: 'dan' });
    expect(await ctx.db.selectFrom('invites').select('accepted_by').execute()).toEqual([{ accepted_by: 'dan' }]);
    expect(await ctx.db.selectFrom('entity_members').select('role').where('user_id', '=', 'dan').execute()).toEqual([{ role: 'member' }]);
  });

  it('rule 4: pre-provisioned user that is deactivated, has an identity elsewhere, or an unverified email -> refused', async () => {
    const { ctx, s } = await setup();
    await s.user('eve', { admin: true, status: 'deactivated' });
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: 'eve@x.com' }) })).toEqual({ refused: 'inactive' });
    await s.user('gus', { admin: true });
    await bind(ctx, 'gus', 'https://other.example.com', 'g');
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: 'gus@x.com' }) })).toEqual({ refused: 'link_required' });
    await s.user('fay', { admin: true });
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: 'fay@x.com', emailVerified: false }) })).toEqual({ refused: 'denied' });
    expect(await identities(ctx)).toHaveLength(1);
  });

  it('rule 4: password account with a verified email (no SSO yet) binds; unverified -> link_required', async () => {
    const { ctx, s } = await setup();
    await s.user('bob');
    await ctx.db.insertInto('password_credentials').values({ user_id: 'bob', hash: 'h', pepper_version: 1, updated_at: new Date().toISOString() }).execute();
    await s.member('acme', 'bob'); // would count as pre-provisioned, but a password account also needs a proven email
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ refused: 'link_required' });
    await ctx.db.updateTable('users').set({ email_verified_at: new Date().toISOString() }).where('id', '=', 'bob').execute();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ userId: 'bob' });
    expect(await identities(ctx)).toMatchObject([{ user_id: 'bob' }]);
  });

  it('rule 4: verified password account that is not otherwise pre-provisioned still binds', async () => {
    const { ctx, s } = await setup();
    await s.user('bob');
    await ctx.db.updateTable('users').set({ email_verified_at: new Date().toISOString() }).where('id', '=', 'bob').execute();
    await ctx.db.insertInto('password_credentials').values({ user_id: 'bob', hash: 'h', pepper_version: 1, updated_at: new Date().toISOString() }).execute();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ userId: 'bob' });
  });

  it('SSO login with a verified matching email marks the user verified; other emails do not', async () => {
    const { ctx, s } = await setup();
    await s.user('bob');
    await bind(ctx, 'bob');
    await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: 'someone-else@x.com' }) });
    const at = async () => (await ctx.db.selectFrom('users').select('email_verified_at').where('id', '=', 'bob').executeTakeFirstOrThrow()).email_verified_at;
    expect(await at()).toBeNull();
    await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: 'BOB@x.com' }) });
    expect(await at()).not.toBeNull();
  });

  it('rule 5: pending invite -> user + identity + accepted invites, atomically', async () => {
    const { ctx } = await setup();
    await invite(ctx);
    await invite(ctx, 'bob@x.com', 'project');
    const r = await admitLogin(ctx, { idpId: 'idp1', claims: claims({ name: 'Bob B' }) });
    if (!('userId' in r)) throw new Error(`refused: ${r.refused}`);
    const u = await ctx.db.selectFrom('users').selectAll().where('id', '=', r.userId).executeTakeFirstOrThrow();
    expect(u).toMatchObject({ email: 'bob@x.com', name: 'Bob B', is_instance_admin: 0 });
    expect(await identities(ctx)).toMatchObject([{ user_id: r.userId, issuer: ISS, subject: 'sub-1', email: 'bob@x.com' }]);
    expect(await ctx.db.selectFrom('invites').select('accepted_by').execute()).toEqual([{ accepted_by: r.userId }, { accepted_by: r.userId }]);
    expect(await ctx.db.selectFrom('entity_members').select('role').where('user_id', '=', r.userId).execute()).toEqual([{ role: 'member' }]);
    expect(await audits(ctx, 'login.succeeded')).toHaveLength(1);
  });

  it('rule 5: expired invite, or every invite now disallowed -> denied, nothing created', async () => {
    const { ctx } = await setup();
    await invite(ctx, 'bob@x.com', 'project');
    await ctx.db.updateTable('entities').set({ allow_external_sharing: 0 }).execute();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ refused: 'denied' });
    await ctx.db.updateTable('invites').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    await ctx.db.updateTable('entities').set({ allow_external_sharing: 1 }).execute();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ refused: 'denied' });
    expect(await ctx.db.selectFrom('users').select('id').where('email', '=', 'bob@x.com').execute()).toHaveLength(0);
    expect(await identities(ctx)).toHaveLength(0);
  });

  it('second IdP with same verified email while logged out -> link_required, no identity row', async () => {
    const { ctx } = await setup();
    await invite(ctx);
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toHaveProperty('userId');
    expect(await admitLogin(ctx, { idpId: 'idp2', claims: claims({ iss: 'https://other.example.com', sub: 'x' }) })).toEqual({ refused: 'link_required' });
    expect(await identities(ctx)).toHaveLength(1);
  });

  it('rule 6: bootstrap admin only when no instance admin exists', async () => {
    const { ctx } = await setup({ bootstrapAdminEmail: 'bob@x.com' });
    // boss is an instance admin already
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ refused: 'denied' });
    await ctx.db.updateTable('users').set({ is_instance_admin: 0 }).execute();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: 'someone@x.com' }) })).toEqual({ refused: 'denied' });
    const r = await admitLogin(ctx, { idpId: 'idp1', claims: claims() });
    if (!('userId' in r)) throw new Error(`refused: ${r.refused}`);
    expect(await ctx.db.selectFrom('users').select(['email', 'is_instance_admin']).where('id', '=', r.userId).executeTakeFirst()).toEqual({ email: 'bob@x.com', is_instance_admin: 1 });
    expect(await identities(ctx)).toHaveLength(1);
  });

  it('concurrent first logins: exactly one bootstrap admin, the others refused', async () => {
    const { ctx } = await setup({ bootstrapAdminEmail: 'bob@x.com' });
    await ctx.db.updateTable('users').set({ is_instance_admin: 0 }).execute();
    const rs = await Promise.all(['a', 'b', 'c'].map((sub) => admitLogin(ctx, { idpId: 'idp1', claims: claims({ sub }) })));
    expect(rs.filter((r) => 'userId' in r)).toHaveLength(1);
    // Losers see either the new user (link_required) or the new admin (denied), depending on commit timing.
    expect(rs.filter((r) => 'refused' in r && ['link_required', 'denied'].includes(r.refused)), JSON.stringify(rs)).toHaveLength(2);
    expect(await ctx.db.selectFrom('users').select('id').where('is_instance_admin', '=', 1).execute()).toHaveLength(1);
    expect(await identities(ctx)).toHaveLength(1);
  });

  it('concurrent logins of one new identity -> same user, one identity', async () => {
    const { ctx } = await setup();
    await invite(ctx);
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => admitLogin(ctx, { idpId: 'idp1', claims: claims() })));
    expect(rs.every((r) => 'userId' in r), JSON.stringify(rs)).toBe(true);
    const ids = new Set(rs.map((r) => ('userId' in r ? r.userId : r.refused)));
    expect(ids.size).toBe(1);
    expect(await identities(ctx)).toHaveLength(1);
    expect(await audits(ctx, 'login.refused')).toHaveLength(0);
  });

  it('READ COMMITTED interleaving: winner commits after rule 1 (before rule 4 users SELECT) -> loser retries to same user', async () => {
    const { ctx } = await setup();
    await invite(ctx);
    let winner: Awaited<ReturnType<typeof admitLogin>> | undefined;
    const loser = await admitLogin(
      raceAfterQueryCtx(ctx, 1, async () => {
        winner = await admitLogin(ctx, { idpId: 'idp1', claims: claims() });
      }),
      { idpId: 'idp1', claims: claims() },
    );
    expect(winner).toEqual(loser);
    expect('userId' in loser).toBe(true);
    expect(await identities(ctx)).toHaveLength(1);
    expect(await audits(ctx, 'login.refused')).toHaveLength(0);
  });

  it('READ COMMITTED interleaving: winner commits after rule 4 users SELECT (before rule 5 invites SELECT) -> loser retries to same user', async () => {
    const { ctx } = await setup();
    await invite(ctx);
    let winner: Awaited<ReturnType<typeof admitLogin>> | undefined;
    const loser = await admitLogin(
      raceAfterQueryCtx(ctx, 2, async () => {
        winner = await admitLogin(ctx, { idpId: 'idp1', claims: claims() });
      }),
      { idpId: 'idp1', claims: claims() },
    );
    expect(winner).toEqual(loser);
    expect('userId' in loser).toBe(true);
    expect(await identities(ctx)).toHaveLength(1);
    expect(await audits(ctx, 'login.refused')).toHaveLength(0);
  });

  it('READ COMMITTED interleaving: other IdP wins invite before rule 5 invites SELECT -> loser sees link_required (not denied)', async () => {
    const { ctx } = await setup();
    await invite(ctx);
    let winner: Awaited<ReturnType<typeof admitLogin>> | undefined;
    const loser = await admitLogin(
      raceAfterQueryCtx(ctx, 2, async () => {
        winner = await admitLogin(ctx, { idpId: 'idp1', claims: claims() });
      }),
      { idpId: 'idp2', claims: claims({ iss: 'https://other.example.com', sub: 'sub-2' }) },
    );
    expect(winner && 'userId' in winner).toBe(true);
    expect(loser).toEqual({ refused: 'link_required' });
    expect(await identities(ctx)).toHaveLength(1);
  });

  it('rule 4 pre-provisioned concurrency: same identity retries cleanly; two IdPs bind at most one identity', async () => {
    const { ctx } = await setup();
    await ensureUser(ctx, SYSTEM, { email: 'bob@x.com', instanceAdmin: true });
    let sameWinner: Awaited<ReturnType<typeof admitLogin>> | undefined;
    const sameLoser = await admitLogin(
      raceAfterQueryCtx(ctx, 1, async () => {
        sameWinner = await admitLogin(ctx, { idpId: 'idp1', claims: claims() });
      }),
      { idpId: 'idp1', claims: claims() },
    );
    expect(sameWinner).toEqual(sameLoser);
    expect('userId' in sameLoser).toBe(true);
    expect(await identities(ctx)).toHaveLength(1);
    expect(await audits(ctx, 'login.refused')).toHaveLength(0);

    await ensureUser(ctx, SYSTEM, { email: 'alice@x.com', instanceAdmin: true });
    let idp1Winner: Awaited<ReturnType<typeof admitLogin>> | undefined;
    const idp2Loser = await admitLogin(
      raceAfterQueryCtx(ctx, 1, async () => {
        idp1Winner = await admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: 'alice@x.com', sub: 'a1' }) });
      }),
      { idpId: 'idp2', claims: claims({ iss: 'https://other.example.com', email: 'alice@x.com', sub: 'a2' }) },
    );
    expect(idp1Winner && 'userId' in idp1Winner).toBe(true);
    expect(idp2Loser).toEqual({ refused: 'link_required' });

    await ensureUser(ctx, SYSTEM, { email: 'carl@x.com', instanceAdmin: true });
    const concurrent = await Promise.all([
      admitLogin(ctx, { idpId: 'idp1', claims: claims({ email: 'carl@x.com', sub: 'c1' }) }),
      admitLogin(ctx, { idpId: 'idp2', claims: claims({ iss: 'https://other.example.com', email: 'carl@x.com', sub: 'c2' }) }),
    ]);
    expect(concurrent.filter((r) => 'userId' in r)).toHaveLength(1);
    expect(concurrent.filter((r) => 'refused' in r && r.refused === 'link_required')).toHaveLength(1);
    expect(await identities(ctx)).toHaveLength(3);
  });

  it('rule 7: nothing matches -> denied', async () => {
    const { ctx } = await setup();
    expect(await admitLogin(ctx, { idpId: 'idp1', claims: claims() })).toEqual({ refused: 'denied' });
  });
});

describe('callback route (end to end against stub IdP)', () => {
  let ctx: Ctx;
  let idp: StubIdp;
  let idp2: StubIdp;
  let idpId: string;
  let idp2Id: string;
  let GET: (req: NextRequest) => Promise<Response>;
  const done: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    const t = await testCtx(); done.push(t.cleanup);
    const c = t.ctx.config;
    Object.assign(process.env, {
      APP_URL: c.appUrl, CONTENT_DOMAIN: c.contentDomain, APP_SECRET: c.appSecret, DB_DIALECT: c.db.dialect,
      DATABASE_URL: c.db.url, STORAGE_PATH: (c.storage as { path: string }).path, LOG_LEVEL: 'silent',
    });
    ctx = await (await import('@/runtime')).getCtx(); // the route's own ctx, on the same database
    done.push(() => ctx.db.destroy());
    GET = (await import('@/app/auth/callback/route')).GET;
    idp = await startStubIdp({ email: 'bob@x.com' }); done.push(idp.close);
    idp2 = await startStubIdp({ email: 'bob@x.com' }); done.push(idp2.close);
    const s = seed(ctx.db);
    await s.user('boss', { admin: true });
    await s.entity('acme', 'boss');
    idpId = (await createIdp(ctx, { userId: 'boss' }, { kind: 'oidc', name: 'One', issuer: idp.issuer, clientId: 'ag', clientSecret: 's' })).id;
    idp2Id = (await createIdp(ctx, { userId: 'boss' }, { kind: 'oidc', name: 'Two', issuer: idp2.issuer, clientId: 'ag', clientSecret: 's' })).id;
    await createInvite(ctx, { userId: 'boss' }, { email: 'bob@x.com', scope: 'entity', targetId: 'acme', role: 'member' });
  });
  afterAll(async () => { for (const c of done.reverse()) await c(); });

  const callback = async (id: string, extra: { linkUserId?: string; cookie?: string } = {}) => {
    const r = await beginLogin(ctx, { idpId: id, returnTo: '/after?x=1', linkUserId: extra.linkUserId });
    const res = await fetch(r.redirectUrl, { redirect: 'manual' });
    const url = res.headers.get('location')!;
    const cookie = [r.attemptCookie.split(';')[0], extra.cookie].filter(Boolean).join('; ');
    return GET(new NextRequest(url, { headers: { cookie } }));
  };
  const setCookies = (res: Response) => res.headers.getSetCookie();

  it('invited user: 303 to returnTo with a session cookie; login cookie cleared', async () => {
    const res = await callback(idpId);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://localhost:3000/after?x=1');
    const sc = setCookies(res);
    expect(sc.some((c) => c.startsWith('ag_login=;') && c.includes('Max-Age=0'))).toBe(true);
    const session = sc.find((c) => c.startsWith('ag_session='))!;
    const u = await getSessionUser(ctx, session.split(';')[0].slice('ag_session='.length));
    expect(u).toMatchObject({ email: 'bob@x.com' });
  });

  it('same email via a second IdP -> 303 /login?error=link_required, no session', async () => {
    const res = await callback(idp2Id);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://localhost:3000/login?error=link_required');
    expect(setCookies(res).some((c) => c.startsWith('ag_session='))).toBe(false);
    expect(setCookies(res).some((c) => c.startsWith('ag_login=;'))).toBe(true);
  });

  it('link attempt: needs the linker\'s own session; links and keeps that session', async () => {
    const bob = await ctx.db.selectFrom('users').select('id').where('email', '=', 'bob@x.com').executeTakeFirstOrThrow();
    const boss = await createSession(ctx, 'boss');
    const wrong = await callback(idp2Id, { linkUserId: bob.id, cookie: `ag_session=${boss.cookieValue}` });
    expect(wrong.headers.get('location')).toBe('http://localhost:3000/login?error=denied');
    const own = await createSession(ctx, bob.id);
    const res = await callback(idp2Id, { linkUserId: bob.id, cookie: `ag_session=${own.cookieValue}` });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://localhost:3000/after?x=1');
    expect(setCookies(res).some((c) => c.startsWith('ag_session='))).toBe(false);
    expect(await ctx.db.selectFrom('identities').select('user_id').where('issuer', '=', idp2.issuer).execute()).toEqual([{ user_id: bob.id }]);
  });

  it('missing login cookie -> /login?error=expired', async () => {
    const res = await GET(new NextRequest('http://localhost:3000/auth/callback?code=x&state=y'));
    expect(res.headers.get('location')).toBe('http://localhost:3000/login?error=expired');
  });
});
