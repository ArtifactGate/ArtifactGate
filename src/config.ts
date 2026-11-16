import fs from 'node:fs';

export type Config = {
  appUrl: string;
  contentDomain: string;
  appSecret: string;
  db: { dialect: 'postgres' | 'sqlite'; url: string };
  storage: { driver: 'local'; path: string };
  bootstrapAdminEmail?: string;
  maxUploadBytes: number;
  auditRetentionDays: number;
  oidc?: { issuer: string; clientId: string; clientSecret?: string; name?: string };
};

export class ConfigError extends Error {
  constructor(public problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

type Env = Record<string, string | undefined>;

/** Reads NAME or NAME_FILE (never both). Returns undefined when neither is set. */
function readSecretish(env: Env, name: string, problems: string[]): string | undefined {
  const direct = env[name];
  const file = env[`${name}_FILE`];
  if (direct && file) {
    problems.push(`${name}: set ${name} or ${name}_FILE, not both`);
    return undefined;
  }
  if (file) {
    try {
      return fs.readFileSync(file, 'utf8').trim();
    } catch {
      problems.push(`${name}_FILE: cannot read ${file}`);
      return undefined;
    }
  }
  return direct || undefined;
}

function positiveInt(env: Env, name: string, fallback: number, problems: string[]): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) problems.push(`${name}: must be a positive integer`);
  return n;
}

export function loadConfig(env: Env): Config {
  const problems: string[] = [];
  const required = (name: string, secret = false) => {
    const v = secret ? readSecretish(env, name, problems) : env[name] || undefined;
    if (v === undefined && !problems.some((p) => p.startsWith(`${name}`))) problems.push(`${name}: required`);
    return v ?? '';
  };

  const appUrl = required('APP_URL').replace(/\/+$/, '');
  if (appUrl && !/^https?:\/\/[^/]+/.test(appUrl)) problems.push('APP_URL: must be an http(s) URL');

  const contentDomain = required('CONTENT_DOMAIN');
  const appSecret = required('APP_SECRET', true);
  if (appSecret && Buffer.byteLength(appSecret) < 32) problems.push('APP_SECRET: must be at least 32 bytes');

  const dialect = required('DB_DIALECT');
  if (dialect && dialect !== 'postgres' && dialect !== 'sqlite') {
    problems.push(`DB_DIALECT: "${dialect}" not supported; use postgres or sqlite`);
  }
  const dbUrl = required('DATABASE_URL', true);

  const driver = env.STORAGE_DRIVER || 'local';
  if (driver !== 'local') problems.push(`STORAGE_DRIVER: "${driver}" not supported; use local`);
  const storagePath = required('STORAGE_PATH');

  const maxUploadBytes = positiveInt(env, 'MAX_UPLOAD_BYTES', 26214400, problems);
  const auditRetentionDays = positiveInt(env, 'AUDIT_RETENTION_DAYS', 365, problems);

  const oidcIssuer = env.OIDC_ISSUER?.trim();
  const oidcClientId = env.OIDC_CLIENT_ID?.trim();
  const oidcSecret = readSecretish(env, 'OIDC_CLIENT_SECRET', problems);
  if (!!oidcIssuer !== !!oidcClientId) problems.push('OIDC_ISSUER and OIDC_CLIENT_ID: set both or neither');

  if (problems.length) throw new ConfigError(problems);
  return {
    appUrl,
    contentDomain,
    appSecret,
    db: { dialect: dialect as 'postgres' | 'sqlite', url: dbUrl },
    storage: { driver: 'local', path: storagePath },
    bootstrapAdminEmail: env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() || undefined,
    maxUploadBytes,
    auditRetentionDays,
    ...(oidcIssuer && oidcClientId && {
      oidc: { issuer: oidcIssuer, clientId: oidcClientId, clientSecret: oidcSecret, name: env.OIDC_NAME?.trim() || undefined },
    }),
  };
}
