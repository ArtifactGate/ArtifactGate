/**
 * Operator CLI: `pnpm admin <command> [--flag value]`. Runs as the SYSTEM actor (bypasses role checks),
 * so it must only ever be reachable from a shell on the server — never from HTTP.
 */
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createApiToken } from '@/auth/tokens';
import { SYSTEM, type Ctx } from '@/domain/ctx';
import { createEntity } from '@/domain/entities';
import { DomainError } from '@/domain/errors';
import { runGc } from '@/jobs/gc';
import { runGroupSync } from '@/jobs/group-sync';
import { seedBuiltinDocs } from '@/jobs/builtin-docs';
import { ensureUser, normalizeEmail } from '@/domain/users';
import type { Config } from '@/config';
import { backup, restoreBackup } from '@/jobs/backup';
import { checkIntegrity } from '@/jobs/integrity';
import { supportBundle } from '@/jobs/support-bundle';

const USAGE = `usage: pnpm admin <command>
  migrate
  gc            (purge artifacts deleted >30 days ago and unreferenced files)
  group-sync    (resolve every Google group grant now)
  seed-docs     (publish the built-in User/Admin guides, or a new version if docs/ changed)
  create-admin  --email <e> [--name <n>]
  create-entity --slug <s> --name <n> --admin-email <e>
  create-token  --email <e> --name <n> [--scope read|write] [--entity <slug>]
  check         [--fast]   (every version's stored files present and, unless --fast, unchanged; exit 1 if not)
  support-bundle           (JSON for a bug report: versions, settings in use, counts; no secrets or content)
  backup        --out <dir>            (database + stored files + manifest; safe while the app runs)
  restore       --from <dir> [--force] (app stopped; --force to replace existing data; then runs check)`;

type IO = { log: (s: string) => void };

export async function run(argv: string[], ctx: Ctx, io: IO = { log: console.log }): Promise<number> {
  const [cmd, ...rest] = argv;
  const { values: f } = parseArgs({
    args: rest, strict: false,
    options: {
      email: { type: 'string' }, name: { type: 'string' }, slug: { type: 'string' }, 'admin-email': { type: 'string' }, scope: { type: 'string' }, entity: { type: 'string' },
      fast: { type: 'boolean' }, out: { type: 'string' }, from: { type: 'string' }, force: { type: 'boolean' },
    },
  });
  const str = (k: string) => (typeof f[k] === 'string' ? (f[k] as string) : undefined);
  const need = (k: string) => {
    const v = str(k);
    if (!v) throw new DomainError('invalid_input', `--${k} is required`);
    return v;
  };
  try {
    switch (cmd) {
      case 'migrate':
        io.log('migrations applied'); // getCtx/testCtx already migrated
        return 0;
      case 'gc': {
        const r = await runGc(ctx);
        io.log(`gc: purged ${r.purgedArtifacts} artifact(s), deleted ${r.deletedBlobs} file(s), pruned ${r.prunedAuditEvents} audit event(s)`);
        return 0;
      }
      case 'group-sync': {
        if (!ctx.config.google) throw new DomainError('invalid_input', 'Google group sync is not configured (GOOGLE_SERVICE_ACCOUNT_JSON, GOOGLE_ADMIN_SUBJECT)');
        const r = await runGroupSync(ctx);
        io.log(`group sync: ${r.grants} grant(s), ${r.failed} failed`);
        return r.failed ? 1 : 0;
      }
      case 'seed-docs': {
        const r = await seedBuiltinDocs(ctx);
        io.log(r.seeded ? 'built-in docs created' : r.updated.length ? `built-in docs updated: ${r.updated.join(', ')}` : 'built-in docs unchanged (or not found)');
        return 0;
      }
      case 'create-admin': {
        const u = await ensureUser(ctx, SYSTEM, { email: need('email'), name: str('name'), instanceAdmin: true });
        io.log(`${u.created ? 'created' : 'ensured'} instance admin ${need('email').toLowerCase()} (${u.id})`);
        return 0;
      }
      case 'create-entity': {
        normalizeEmail(need('admin-email'));
        // One transaction: the admin user and the entity exist together or not at all.
        const id = await ctx.db.transaction().execute(async (trx) => {
          const admin = await ensureUser(ctx, SYSTEM, { email: need('admin-email') }, trx);
          return (await createEntity(ctx, SYSTEM, { slug: need('slug'), name: need('name'), adminUserId: admin.id }, trx)).id;
        });
        io.log(`created entity ${need('slug')} (${id}) with admin ${need('admin-email').toLowerCase()}`);
        return 0;
      }
      case 'create-token': {
        const email = need('email').toLowerCase();
        const user = await ctx.db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst();
        if (!user) throw new DomainError('not_found', `no user ${email}; run create-admin or create-entity first`);
        let entityId: string | undefined;
        if (str('entity')) {
          const e = await ctx.db.selectFrom('entities').select('id').where('slug', '=', str('entity')!).executeTakeFirst();
          if (!e) throw new DomainError('not_found', `no entity ${str('entity')}`);
          entityId = e.id;
        }
        const scope = (str('scope') ?? 'write') as 'read' | 'write';
        const { token } = await createApiToken(ctx, SYSTEM, { userId: user.id, name: need('name'), scope, entityId });
        io.log(`token for ${email} (shown once, store it now):\n${token}`);
        return 0;
      }
      case 'check': {
        const r = await checkIntegrity(ctx, { verifyHashes: !f.fast });
        for (const m of r.missing) io.log(`missing ${m.sha}: ${m.versions.map((v) => `${v.artifactId} v${v.version} ${v.path}`).join(', ')}`);
        for (const c of r.corrupt) io.log(`corrupt ${c.sha}: ${c.versions.map((v) => `${v.artifactId} v${v.version} ${v.path}`).join(', ')}`);
        io.log(`check: ${r.checked} file(s), ${r.missing.length} missing, ${r.corrupt.length} corrupt${f.fast ? ' (contents not hashed: --fast)' : ''}`);
        return r.missing.length || r.corrupt.length ? 1 : 0;
      }
      case 'support-bundle':
        io.log(JSON.stringify(await supportBundle(ctx), null, 2));
        return 0;
      case 'backup': {
        const m = await backup(ctx, need('out')).catch((e: unknown) => {
          throw new DomainError('invalid_input', `backup failed (nothing kept): ${e instanceof Error ? e.message : String(e)}`);
        });
        io.log(`backup: ${m.dialect} database + ${m.files} file(s) in ${need('out')}`);
        return 0;
      }
      case 'restore':
        io.log('restore runs before the app opens its database: use `pnpm admin restore --from <dir>` directly');
        return 1;
      default:
        io.log(USAGE);
        return 1;
    }
  } catch (e) {
    if (e instanceof DomainError) {
      io.log(`error: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

/**
 * `restore` works from config alone: the database it replaces must not be open (and SQLite's file is replaced whole).
 * Afterwards it opens the restored data (migrating it if the backup is older) and runs `check`.
 */
export async function runRestore(argv: string[], config: Config, openCtx: () => Promise<Ctx>, io: IO = { log: console.log }): Promise<number> {
  const { values: f } = parseArgs({ args: argv, strict: false, options: { from: { type: 'string' }, force: { type: 'boolean' } } });
  if (typeof f.from !== 'string') {
    io.log('error: --from is required');
    return 1;
  }
  try {
    const m = await restoreBackup(config, f.from, { force: !!f.force });
    io.log(`restored ${m.dialect} database and ${m.files} file(s) from ${f.from} (backup of ${m.createdAt})`);
  } catch (e) {
    io.log(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const ctx = await openCtx();
  try {
    return await run(['check'], ctx, io);
  } finally {
    await ctx.db.destroy();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.loadEnvFile();
  } catch {}
  if (process.argv[2] === 'restore') {
    const { loadConfig } = await import('@/config');
    const { getCtx } = await import('@/runtime');
    process.exit(await runRestore(process.argv.slice(3), loadConfig(process.env), getCtx));
  }
  const { getCtx } = await import('@/runtime');
  const ctx = await getCtx();
  const code = await run(process.argv.slice(2), ctx);
  await ctx.db.destroy();
  process.exit(code);
}
