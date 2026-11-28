import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, contentDomainProblem, loadConfig } from '@/config';

const SECRET = 'x'.repeat(32);
const base = {
  APP_URL: 'https://ag.example.com',
  CONTENT_DOMAIN: 'content.example.com',
  APP_SECRET: SECRET,
  DB_DIALECT: 'sqlite',
  DATABASE_URL: 'file:./data/ag.db',
  STORAGE_DRIVER: 'local',
  STORAGE_PATH: './data/blobs',
};

describe('loadConfig', () => {
  it('loads minimal valid env', () => {
    const c = loadConfig(base);
    expect(c.appUrl).toBe('https://ag.example.com');
    expect(c.contentDomain).toBe('content.example.com');
    expect(c.db).toEqual({ dialect: 'sqlite', url: 'file:./data/ag.db' });
    expect(c.storage).toEqual({ driver: 'local', path: './data/blobs' });
    expect(c.appSecret).toBe(SECRET);
  });

  it('refuses the .env.example placeholder secret in production, allows it in development', () => {
    const placeholder = 'change-me-to-at-least-32-random-bytes!!';
    expect(() => loadConfig({ ...base, APP_SECRET: placeholder, NODE_ENV: 'production' })).toThrow(/APP_SECRET: still the example value/);
    expect(loadConfig({ ...base, APP_SECRET: placeholder, NODE_ENV: 'development' }).appSecret).toBe(placeholder);
  });

  it('reads APP_SECRET_FILE', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-')), 'secret');
    fs.writeFileSync(f, 'y'.repeat(40) + '\n');
    const rest: Record<string, string | undefined> = { ...base, APP_SECRET: undefined };
    expect(loadConfig({ ...rest, APP_SECRET_FILE: f }).appSecret).toBe('y'.repeat(40));
  });

  it('rejects both APP_SECRET and APP_SECRET_FILE', () => {
    expect(() => loadConfig({ ...base, APP_SECRET_FILE: '/x' })).toThrow(/APP_SECRET.*not both/);
  });

  it('rejects APP_SECRET shorter than 32 bytes', () => {
    expect(() => loadConfig({ ...base, APP_SECRET: 'short' })).toThrow(/APP_SECRET/);
  });

  it('rejects DB_DIALECT=oracle with message naming allowed values', () => {
    expect(() => loadConfig({ ...base, DB_DIALECT: 'oracle' })).toThrow(/postgres, mysql .* or sqlite/);
  });

  it('accepts DB_DIALECT=mysql (MySQL and MariaDB)', () => {
    expect(loadConfig({ ...base, DB_DIALECT: 'mysql', DATABASE_URL: 'mysql://u:p@db:3306/ag' }).db).toEqual({ dialect: 'mysql', url: 'mysql://u:p@db:3306/ag' });
  });

  it('defaults maxUploadBytes to 26214400 and auditRetentionDays to 365', () => {
    const c = loadConfig(base);
    expect(c.maxUploadBytes).toBe(26214400);
    expect(c.auditRetentionDays).toBe(365);
  });

  it('collects multiple errors in one ConfigError', () => {
    try {
      loadConfig({ ...base, APP_SECRET: 'short', DB_DIALECT: 'oracle', APP_URL: undefined });
      throw new Error('should throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).problems.length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('loadConfig oidc', () => {
  it('is absent by default', () => expect(loadConfig(base).oidc).toBeUndefined());
  it('parses OIDC_* env', () => {
    const c = loadConfig({ ...base, OIDC_ISSUER: 'https://idp.example.com', OIDC_CLIENT_ID: 'cid', OIDC_CLIENT_SECRET: 's', OIDC_NAME: 'Corp' });
    expect(c.oidc).toEqual({ issuer: 'https://idp.example.com', clientId: 'cid', clientSecret: 's', name: 'Corp' });
  });
  it('reads OIDC_CLIENT_SECRET_FILE', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-')), 'sec');
    fs.writeFileSync(f, 'filesecret\n');
    const c = loadConfig({ ...base, OIDC_ISSUER: 'https://i.example.com', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET_FILE: f });
    expect(c.oidc?.clientSecret).toBe('filesecret');
  });
  it('rejects issuer without client id and vice versa', () => {
    expect(() => loadConfig({ ...base, OIDC_ISSUER: 'https://i.example.com' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, OIDC_ISSUER: 'not a url', OIDC_CLIENT_ID: 'c' })).toThrow(/OIDC_ISSUER: must be a URL/);
    expect(() => loadConfig({ ...base, OIDC_ISSUER: 'http://idp.example.com', OIDC_CLIENT_ID: 'c' })).toThrow(/OIDC_ISSUER: must be https/);
    expect(loadConfig({ ...base, OIDC_ISSUER: 'http://localhost:4000', OIDC_CLIENT_ID: 'c' }).oidc?.issuer).toBe('http://localhost:4000');
    expect(() => loadConfig({ ...base, OIDC_CLIENT_ID: 'c' })).toThrow(ConfigError);
  });
});

describe('loadConfig password + mail', () => {
  const P = 'p'.repeat(32);
  it('password login off without a pepper; bcrypt rounds default 12', () => {
    const c = loadConfig(base);
    expect(c.password).toBeUndefined();
    expect(c.bcryptRounds).toBe(12);
    expect(c.mail).toBeUndefined();
  });
  it('reads pepper, version and previous pepper', () => {
    const c = loadConfig({ ...base, PASSWORD_PEPPER: P, PASSWORD_PEPPER_VERSION: '2', PASSWORD_PEPPER_PREVIOUS: 'q'.repeat(32), PASSWORD_PEPPER_PREVIOUS_VERSION: '1', BCRYPT_ROUNDS: '4' });
    expect(c.password).toEqual({ pepper: P, version: 2, previous: { pepper: 'q'.repeat(32), version: 1 } });
    expect(c.bcryptRounds).toBe(4);
  });
  it('rejects a short pepper and a previous pepper without its version', () => {
    expect(() => loadConfig({ ...base, PASSWORD_PEPPER: 'short' })).toThrow(/PASSWORD_PEPPER: must be at least 32 bytes/);
    expect(() => loadConfig({ ...base, PASSWORD_PEPPER: P, PASSWORD_PEPPER_PREVIOUS: 'q'.repeat(32) })).toThrow(/PASSWORD_PEPPER_PREVIOUS_VERSION/);
    expect(() => loadConfig({ ...base, PASSWORD_PEPPER: P, PASSWORD_PEPPER_PREVIOUS: 'q'.repeat(32), PASSWORD_PEPPER_PREVIOUS_VERSION: '1' })).toThrow(/must differ/);
  });
  it('reads SMTP_URL + MAIL_FROM (both or neither)', () => {
    expect(loadConfig({ ...base, SMTP_URL: 'smtp://u:p@mail:587', MAIL_FROM: 'AG <ag@x.com>' }).mail).toEqual({ url: 'smtp://u:p@mail:587', from: 'AG <ag@x.com>' });
    expect(() => loadConfig({ ...base, SMTP_URL: 'smtp://mail' })).toThrow(/SMTP_URL and MAIL_FROM/);
  });
});

describe('loadConfig google', () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const SA = JSON.stringify({ client_email: 'sync@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  it('absent by default; interval 15', () => {
    const c = loadConfig(base);
    expect(c.google).toBeUndefined();
    expect(c.groupSyncIntervalMin).toBe(15);
  });
  it('reads SA JSON (+ _FILE) and admin subject', () => {
    expect(loadConfig({ ...base, GOOGLE_SERVICE_ACCOUNT_JSON: SA, GOOGLE_ADMIN_SUBJECT: 'Admin@Corp.com', GROUP_SYNC_INTERVAL: '5' })).toMatchObject({
      google: { clientEmail: 'sync@proj.iam.gserviceaccount.com', privateKey: expect.stringContaining('PRIVATE KEY'), adminSubject: 'admin@corp.com' },
      groupSyncIntervalMin: 5,
    });
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-')), 'sa.json');
    fs.writeFileSync(f, SA);
    expect(loadConfig({ ...base, GOOGLE_SERVICE_ACCOUNT_JSON_FILE: f, GOOGLE_ADMIN_SUBJECT: 'a@corp.com' }).google?.clientEmail).toBe('sync@proj.iam.gserviceaccount.com');
  });
  it('rejects bad JSON, missing fields, half config', () => {
    expect(() => loadConfig({ ...base, GOOGLE_SERVICE_ACCOUNT_JSON: '{nope', GOOGLE_ADMIN_SUBJECT: 'a@corp.com' })).toThrow(/GOOGLE_SERVICE_ACCOUNT_JSON: not valid JSON/);
    expect(() => loadConfig({ ...base, GOOGLE_SERVICE_ACCOUNT_JSON: '{}', GOOGLE_ADMIN_SUBJECT: 'a@corp.com' })).toThrow(/needs client_email and private_key/);
    expect(() => loadConfig({ ...base, GOOGLE_SERVICE_ACCOUNT_JSON: SA })).toThrow(/set both or neither/);
    expect(() => loadConfig({ ...base, GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'a@b', private_key: 'not-a-key' }), GOOGLE_ADMIN_SUBJECT: 'a@corp.com' }))
      .toThrow(/GOOGLE_SERVICE_ACCOUNT_JSON: private_key is not a valid PEM private key/);
  });

  it('refuses a CONTENT_DOMAIN that is the app host, inside it or around it (same site); local setups pass', () => {
    expect(contentDomainProblem('ag.example.com', 'usercontent.example.net')).toBeNull();
    expect(contentDomainProblem('ag.example.com', 'ag.example.com')).toMatch(/must not be the app's host/);
    expect(contentDomainProblem('ag.example.com', 'example.com')).toMatch(/must not contain the app's host/);
    expect(contentDomainProblem('example.com', 'c.example.com')).toMatch(/must not be inside the app's host/);
    expect(contentDomainProblem('localhost', 'content.localhost')).toBeNull();
    expect(contentDomainProblem('127.0.0.1', 'c.localhost')).toBeNull();
    expect(() => loadConfig({ ...base, APP_URL: 'https://ag.example.com', CONTENT_DOMAIN: 'example.com' })).toThrow(/CONTENT_DOMAIN: must not contain/);
  });
});
