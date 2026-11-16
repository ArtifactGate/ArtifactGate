import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, loadConfig } from '@/config';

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

  it('rejects DB_DIALECT=mysql with message naming allowed values', () => {
    expect(() => loadConfig({ ...base, DB_DIALECT: 'mysql' })).toThrow(/postgres.*sqlite/);
  });

  it('defaults maxUploadBytes to 26214400 and auditRetentionDays to 365', () => {
    const c = loadConfig(base);
    expect(c.maxUploadBytes).toBe(26214400);
    expect(c.auditRetentionDays).toBe(365);
  });

  it('collects multiple errors in one ConfigError', () => {
    try {
      loadConfig({ ...base, APP_SECRET: 'short', DB_DIALECT: 'mysql', APP_URL: undefined });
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
    expect(() => loadConfig({ ...base, OIDC_CLIENT_ID: 'c' })).toThrow(ConfigError);
  });
});
