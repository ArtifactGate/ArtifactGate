import { createPrivateKey } from 'node:crypto';
import fs from 'node:fs';

export type Config = {
  appUrl: string;
  contentDomain: string;
  appSecret: string;
  db: { dialect: 'postgres' | 'sqlite' | 'mysql'; url: string };
  storage:
    | { driver: 'local'; path: string }
    | { driver: 's3'; endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; prefix: string; pathStyle: boolean }
    | { driver: 'azure'; account: string; key: string; container: string; endpoint: string; prefix: string };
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
  /** Where rate limits and the sign-in throttle count: this process, or the database (several replicas). */
  rateLimitStore: 'memory' | 'database';
  /** Single-user mode: this account is signed in automatically, on this machine only (src/auth/single-user.ts). */
  singleUserEmail?: string;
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
  if (appUrl && contentDomain && /^https?:\/\/[^/]+/.test(appUrl)) {
    const problem = contentDomainProblem(new URL(appUrl).hostname, contentDomain);
    if (problem) problems.push(`CONTENT_DOMAIN: ${problem}`);
  }
  const appSecret = required('APP_SECRET', true);
  if (appSecret && Buffer.byteLength(appSecret) < 32) problems.push('APP_SECRET: must be at least 32 bytes');
  // The .env.example value is public: never let a production server run on it (dev setups may keep it).
  if (env.NODE_ENV === 'production' && appSecret.startsWith('change-me')) problems.push('APP_SECRET: still the example value; set 32+ random bytes (openssl rand -base64 48)');

  const dialect = required('DB_DIALECT');
  if (dialect && dialect !== 'postgres' && dialect !== 'sqlite' && dialect !== 'mysql') {
    problems.push(`DB_DIALECT: "${dialect}" not supported; use postgres, mysql (MySQL 8.0+ / MariaDB 10.11+) or sqlite`);
  }
  const dbUrl = required('DATABASE_URL', true);

  const driver = env.STORAGE_DRIVER || 'local';
  let storage: Config['storage'] = { driver: 'local', path: '' };
  if (driver === 'local') {
    storage = { driver: 'local', path: required('STORAGE_PATH') };
  } else if (driver === 's3') {
    const endpoint = required('S3_ENDPOINT').replace(/\/+$/, '');
    let u: URL | null = null;
    try { u = endpoint ? new URL(endpoint) : null; } catch { problems.push('S3_ENDPOINT: must be a URL, e.g. https://s3.eu-west-1.amazonaws.com or http://minio:9000'); }
    if (u && !['https:', 'http:'].includes(u.protocol)) problems.push('S3_ENDPOINT: must be http(s)');
    if (u && (u.username || u.password)) problems.push('S3_ENDPOINT: no credentials in the URL; use S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY');
    if (u && (u.search || u.hash)) problems.push('S3_ENDPOINT: no query or fragment');
    const bucket = required('S3_BUCKET');
    if (bucket && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) problems.push('S3_BUCKET: 3-63 lowercase letters, digits, dots or dashes (AWS naming rules)');
    if (u && bucket && u.pathname.split('/').includes(bucket)) problems.push('S3_ENDPOINT: should not include the bucket (set it in S3_BUCKET only)');
    // Every segment a real name: "." / ".." would be resolved by URL parsing and move writes elsewhere (even another bucket).
    const prefix = env.S3_PREFIX ?? '';
    if (prefix && !/^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+$/.test(prefix)) problems.push('S3_PREFIX: folder names (letters, digits, . _ -, not starting with a dot) each ending in "/", e.g. artifactgate/');
    const pathStyle = (env.S3_PATH_STYLE ?? 'true').toLowerCase();
    if (!['true', 'false'].includes(pathStyle)) problems.push('S3_PATH_STYLE: true or false');
    if (pathStyle === 'false' && u?.protocol === 'https:' && bucket.includes('.')) problems.push('S3_BUCKET: a dotted bucket name breaks TLS with virtual-hosted style; set S3_PATH_STYLE=true');
    storage = {
      driver: 's3', endpoint, bucket, region: env.S3_REGION || 'us-east-1',
      accessKeyId: required('S3_ACCESS_KEY_ID'), secretAccessKey: required('S3_SECRET_ACCESS_KEY', true), prefix, pathStyle: pathStyle !== 'false',
    };
  } else if (driver === 'azure') {
    const account = required('AZURE_STORAGE_ACCOUNT');
    if (account && !/^[a-z0-9]{3,24}$/.test(account)) problems.push('AZURE_STORAGE_ACCOUNT: 3-24 lowercase letters and digits');
    const key = required('AZURE_STORAGE_KEY', true);
    if (key && !/^[A-Za-z0-9+/]+={0,2}$/.test(key)) problems.push('AZURE_STORAGE_KEY: the base64 account key (Access keys in the Azure portal)');
    const container = required('AZURE_STORAGE_CONTAINER');
    if (container && !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,62}$/.test(container)) problems.push('AZURE_STORAGE_CONTAINER: 3-63 lowercase letters, digits or single dashes');
    const endpoint = (env.AZURE_STORAGE_ENDPOINT || `https://${account}.blob.core.windows.net`).replace(/\/+$/, '');
    let u: URL | null = null;
    try { u = new URL(endpoint); } catch { problems.push('AZURE_STORAGE_ENDPOINT: must be a URL, e.g. https://myaccount.blob.core.windows.net or http://azurite:10000/devstoreaccount1'); }
    if (u && !['https:', 'http:'].includes(u.protocol)) problems.push('AZURE_STORAGE_ENDPOINT: must be http(s)');
    if (u && (u.username || u.password || u.search || u.hash)) problems.push('AZURE_STORAGE_ENDPOINT: no credentials, query or fragment (no SAS URLs: use AZURE_STORAGE_KEY)');
    const prefix = env.AZURE_STORAGE_PREFIX ?? '';
    if (prefix && !/^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+$/.test(prefix)) problems.push('AZURE_STORAGE_PREFIX: folder names (letters, digits, . _ -, not starting with a dot) each ending in "/", e.g. artifactgate/');
    storage = { driver: 'azure', account, key, container, endpoint, prefix };
  } else {
    problems.push(`STORAGE_DRIVER: "${driver}" not supported; use local, s3 (also Google Cloud Storage) or azure`);
  }

  // Single-user mode signs in without a password, so it is refused anywhere but this machine.
  const singleUserEmail = env.SINGLE_USER_EMAIL?.trim().toLowerCase() || undefined;
  if (singleUserEmail) {
    if (!/^[^@\s]+@[^@\s]+$/.test(singleUserEmail)) problems.push('SINGLE_USER_EMAIL: an email address (the local account)');
    let host = '';
    try { host = new URL(appUrl).hostname; } catch { /* APP_URL is reported above */ }
    if (host && !['localhost', '127.0.0.1', '[::1]'].includes(host)) problems.push(`SINGLE_USER_EMAIL: only for a server on this machine (APP_URL must be http://localhost:<port>, not ${host})`);
    if (env.CLIENT_IP_HEADER?.trim()) problems.push('SINGLE_USER_EMAIL: not behind a proxy (CLIENT_IP_HEADER is set)');
  }

  const rateLimitStore = (env.RATE_LIMIT_STORE || 'memory').toLowerCase();
  if (rateLimitStore !== 'memory' && rateLimitStore !== 'database') problems.push('RATE_LIMIT_STORE: memory (one replica) or database (several replicas share the counts)');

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
    db: { dialect: dialect as Config['db']['dialect'], url: dbUrl },
    storage,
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
    ...(singleUserEmail && { singleUserEmail }),
    rateLimitStore: rateLimitStore as Config['rateLimitStore'],
    ...(oidcIssuer && oidcClientId && {
      oidc: { issuer: oidcIssuer, clientId: oidcClientId, clientSecret: oidcSecret, name: env.OIDC_NAME?.trim() || undefined },
    }),
  };
}

/**
 * Artifact pages run on `v-<version>.<CONTENT_DOMAIN>`: that must be another site than the app, or artifact scripts
 * share the app's site (SameSite cookies, same-site requests). The same name, or one inside the other, always is;
 * siblings under one registrable domain (ag.example.com + usercontent.example.com) can't be told apart without the
 * public suffix list, so the docs ask for a separate domain. Local setups (localhost, an IP) are left alone.
 */
export function contentDomainProblem(appHost: string, contentDomain: string): string | null {
  const app = appHost.toLowerCase().replace(/^\[|\]$/g, '');
  const content = contentDomain.toLowerCase().replace(/\.$/, '');
  if (app === 'localhost' || app.endsWith('.localhost') || /^[\d.]+$/.test(app) || app.includes(':')) return null;
  if (content === app) return `must not be the app's host (${app}): artifact pages would share the app's site`;
  if (app.endsWith(`.${content}`)) return `must not contain the app's host (${app} is inside ${content}): artifact pages would share the app's site`;
  if (content.endsWith(`.${app}`)) return `must not be inside the app's host (${app}): artifact pages would share the app's site`;
  return null;
}
