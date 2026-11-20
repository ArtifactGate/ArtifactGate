import { createPrivateKey } from 'node:crypto';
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
  /** Password login is on only when a pepper is configured. */
  password?: { pepper: string; version: number; previous?: { pepper: string; version: number } };
  bcryptRounds: number;
  /** Outgoing mail; unset → links are copied by hand. */
  mail?: { url: string; from: string };
  /** Header our reverse proxy sets with the client IP (e.g. cf-connecting-ip, x-forwarded-for). Unset → no per-IP limits. */
  clientIpHeader?: string;
  /** Google Directory API (group sync): service account with domain-wide delegation, impersonating adminSubject. */
  google?: { clientEmail: string; privateKey: string; adminSubject: string };
  groupSyncIntervalMin: number;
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
  // The .env.example value is public: never let a production server run on it (dev setups may keep it).
  if (env.NODE_ENV === 'production' && appSecret.startsWith('change-me')) problems.push('APP_SECRET: still the example value; set 32+ random bytes (openssl rand -base64 48)');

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
  if (oidcIssuer) {
    // Same rule as Admin → Sign-in providers: https, or http only for a local dev provider. Caught at boot, not at first login.
    let u: URL | null = null;
    try { u = new URL(oidcIssuer); } catch { problems.push('OIDC_ISSUER: must be a URL'); }
    if (u && u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) {
      problems.push('OIDC_ISSUER: must be https (http only for localhost)');
    }
  }

  const pepper = readSecretish(env, 'PASSWORD_PEPPER', problems);
  const pepperVersion = positiveInt(env, 'PASSWORD_PEPPER_VERSION', 1, problems);
  const prevPepper = readSecretish(env, 'PASSWORD_PEPPER_PREVIOUS', problems);
  const prevVersion = env.PASSWORD_PEPPER_PREVIOUS_VERSION ? positiveInt(env, 'PASSWORD_PEPPER_PREVIOUS_VERSION', 0, problems) : undefined;
  if (pepper && Buffer.byteLength(pepper) < 32) problems.push('PASSWORD_PEPPER: must be at least 32 bytes');
  if (prevPepper && !pepper) problems.push('PASSWORD_PEPPER_PREVIOUS: needs PASSWORD_PEPPER');
  if (prevPepper && prevVersion === undefined) problems.push('PASSWORD_PEPPER_PREVIOUS_VERSION: required with PASSWORD_PEPPER_PREVIOUS');
  if (prevPepper && prevVersion === pepperVersion) problems.push('PASSWORD_PEPPER_PREVIOUS_VERSION: must differ from PASSWORD_PEPPER_VERSION');
  const bcryptRounds = positiveInt(env, 'BCRYPT_ROUNDS', 12, problems);
  if (bcryptRounds < 4 || bcryptRounds > 15) problems.push('BCRYPT_ROUNDS: must be between 4 and 15');

  const smtpUrl = readSecretish(env, 'SMTP_URL', problems);
  const mailFrom = env.MAIL_FROM?.trim();
  if (!!smtpUrl !== !!mailFrom) problems.push('SMTP_URL and MAIL_FROM: set both or neither');
  if (smtpUrl && !/^smtps?:\/\//.test(smtpUrl)) problems.push('SMTP_URL: must start with smtp:// or smtps://');

  const saRaw = readSecretish(env, 'GOOGLE_SERVICE_ACCOUNT_JSON', problems);
  const adminSubject = env.GOOGLE_ADMIN_SUBJECT?.trim().toLowerCase();
  let google: Config['google'];
  if (!!saRaw !== !!adminSubject) problems.push('GOOGLE_SERVICE_ACCOUNT_JSON and GOOGLE_ADMIN_SUBJECT: set both or neither');
  else if (saRaw && adminSubject) {
    let sa: { client_email?: unknown; private_key?: unknown } | undefined;
    try { sa = JSON.parse(saRaw); } catch { problems.push('GOOGLE_SERVICE_ACCOUNT_JSON: not valid JSON'); }
    if (sa && (typeof sa.client_email !== 'string' || typeof sa.private_key !== 'string')) problems.push('GOOGLE_SERVICE_ACCOUNT_JSON: needs client_email and private_key');
    else if (sa) {
      try {
        createPrivateKey(sa.private_key as string);
        google = { clientEmail: sa.client_email as string, privateKey: sa.private_key as string, adminSubject };
      } catch {
        problems.push('GOOGLE_SERVICE_ACCOUNT_JSON: private_key is not a valid PEM private key');
      }
    }
  }
  const groupSyncIntervalMin = positiveInt(env, 'GROUP_SYNC_INTERVAL', 15, problems);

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
    bcryptRounds,
    ...(pepper && {
      password: { pepper, version: pepperVersion, ...(prevPepper && prevVersion !== undefined && { previous: { pepper: prevPepper, version: prevVersion } }) },
    }),
    ...(smtpUrl && mailFrom && { mail: { url: smtpUrl, from: mailFrom } }),
    groupSyncIntervalMin,
    ...(google && { google }),
    ...(env.CLIENT_IP_HEADER?.trim() && { clientIpHeader: env.CLIENT_IP_HEADER.trim().toLowerCase() }),
    ...(oidcIssuer && oidcClientId && {
      oidc: { issuer: oidcIssuer, clientId: oidcClientId, clientSecret: oidcSecret, name: env.OIDC_NAME?.trim() || undefined },
    }),
  };
}
