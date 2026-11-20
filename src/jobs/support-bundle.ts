import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'kysely';
import type { Ctx } from '@/domain/ctx';
import { checkIntegrity } from './integrity';

/**
 * What an operator attaches to a bug report: versions, platform, which features are configured (yes/no only),
 * migrations, row counts and a quick integrity summary. Never secrets, emails, names, URLs with credentials or content.
 */
export async function supportBundle(ctx: Ctx): Promise<Record<string, unknown>> {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { version?: string };
  const count = async (table: 'users' | 'entities' | 'projects' | 'artifacts' | 'versions' | 'version_files' | 'comments' | 'api_tokens' | 'audit_events') =>
    Number((await ctx.db.selectFrom(table).select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
  const migrations = await sql<{ name: string }>`select name from kysely_migration order by name`.execute(ctx.db)
    .then((r) => r.rows.map((x) => x.name), () => []);
  const integrity = await checkIntegrity(ctx, { verifyHashes: false });
  const c = ctx.config;
  return {
    generatedAt: new Date().toISOString(),
    app: { version: pkg.version ?? 'unknown', node: process.version, platform: `${os.platform()} ${os.arch()}`, uptimeSec: Math.round(process.uptime()) },
    config: {
      dialect: c.db.dialect,
      storage: c.storage.driver,
      appUrlHttps: c.appUrl.startsWith('https://'),
      contentDomainSet: !!c.contentDomain,
      oidcFromEnv: !!c.oidc,
      passwords: !!c.password,
      mail: !!c.mail,
      googleGroups: !!c.google,
      clientIpHeader: !!c.clientIpHeader,
      maxUploadBytes: c.maxUploadBytes,
      auditRetentionDays: c.auditRetentionDays,
    },
    migrations,
    counts: {
      users: await count('users'), entities: await count('entities'), projects: await count('projects'), artifacts: await count('artifacts'),
      versions: await count('versions'), files: await count('version_files'), comments: await count('comments'), apiTokens: await count('api_tokens'),
      auditEvents: await count('audit_events'),
    },
    integrity: { checked: integrity.checked, missing: integrity.missing.length },
  };
}
