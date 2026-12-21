import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@/config';
import { publishArtifact } from '@/domain/artifacts';
import type { Ctx } from '@/domain/ctx';
import { readiness } from '@/ops/health';
import { runGc } from '@/jobs/gc';
import { backup } from '@/jobs/backup';
import { openBlobStore } from '@/storage';
import { createAzureBlobStore, sharedKey, type AzureConfig } from '@/storage/azure-blob-store';
import { fakeAzure } from '../helpers/fake-azure';
import { seed, testCtx } from '../helpers/seed';

// Azurite's well-known development account (public, documented by Microsoft).
const DEV = { account: 'devstoreaccount1', key: 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==' };
let az: Awaited<ReturnType<typeof fakeAzure>>;
let cfg: AzureConfig;
beforeEach(async () => {
  az = await fakeAzure({ ...DEV, container: 'ag-test', pageSize: 2 });
  cfg = { driver: 'azure', ...DEV, container: 'ag-test', endpoint: az.endpoint, prefix: 'ag/' };
});
afterEach(async () => az.close());

const text = (s: string) => new TextEncoder().encode(s);
const age = (sha: string, ms: number) => { az.blobs.get(`ag/${sha.slice(0, 2)}/${sha}`)!.modified = new Date(Date.now() - ms); };

describe('Shared Key', () => {
  it('signs the documented string: verb, standard headers, sorted x-ms-* headers, /account/path, sorted query', () => {
    const url = new URL('http://127.0.0.1:10000/devstoreaccount1/c?restype=container&comp=list&prefix=ag%2F');
    const headers = { 'x-ms-version': '2021-12-02', 'x-ms-date': 'Fri, 24 May 2013 00:00:00 GMT' };
    const toSign = 'GET\n\n\n\n\n\n\n\n\n\n\n\nx-ms-date:Fri, 24 May 2013 00:00:00 GMT\nx-ms-version:2021-12-02\n/devstoreaccount1/devstoreaccount1/c\ncomp:list\nprefix:ag/\nrestype:container';
    const want = crypto.createHmac('sha256', Buffer.from(DEV.key, 'base64')).update(toSign).digest('base64');
    expect(sharedKey(DEV.account, DEV.key, { method: 'GET', url, headers })).toBe(`SharedKey devstoreaccount1:${want}`);
  });
});

describe('Azure blob store', () => {
  it('put/get/has/delete under the prefix; list pages through everything', async () => {
    const store = createAzureBlobStore(cfg);
    const shas = [];
    for (const s of ['a', 'b', 'c', 'd', 'e']) shas.push(await store.put(text(s)));
    expect([...az.blobs.keys()].every((k) => /^ag\/[0-9a-f]{2}\/[0-9a-f]{64}$/.test(k))).toBe(true);
    expect(new TextDecoder().decode((await store.get(shas[0]))!)).toBe('a');
    expect(await store.has(shas[1])).toBe(true);
    const listed = [];
    for await (const b of store.list()) listed.push(b.sha);
    expect(listed.sort()).toEqual([...shas].sort()); // 3 pages of 2
    await store.delete(shas[0]);
    expect(await store.get(shas[0])).toBeNull();
    expect(await store.has(shas[0])).toBe(false);
    await expect(store.get('nope')).rejects.toThrow(/invalid sha256/);
  });

  it('GC deletes conditionally (a fresh or re-put blob survives); retries 5xx; a wrong key or missing container is an error', async () => {
    const store = createAzureBlobStore(cfg);
    const sha = await store.put(new Uint8Array([1, 2, 3]));
    expect(await store.deleteIfStale(sha, Date.now() - 3600_000)).toBe(false); // fresh: the service refuses (412)
    expect(az.state.requests.at(-1)).toMatch(/^DELETE /); // one conditional request, no HEAD first
    age(sha, 2 * 3600_000);
    az.state.failNext = 2;
    expect(await store.deleteIfStale(sha, Date.now() - 3600_000)).toBe(true);
    expect(az.blobs.size).toBe(0);
    expect(await store.deleteIfStale(sha, Date.now())).toBe(false); // already gone
    await expect(createAzureBlobStore({ ...cfg, key: Buffer.from('wrong').toString('base64') }).has(sha)).rejects.toThrow(/HTTP 403/);
    const noContainer = createAzureBlobStore({ ...cfg, container: 'missing' });
    await expect(noContainer.get(sha)).rejects.toThrow(/ContainerNotFound/);
    await expect(noContainer.check()).rejects.toThrow(/ContainerNotFound/);
  });

  it('config: STORAGE_DRIVER=azure reads AZURE_STORAGE_* and checks them', () => {
    const base = { APP_URL: 'http://localhost:3000', CONTENT_DOMAIN: 'c.localhost', APP_SECRET: 'x'.repeat(32), DB_DIALECT: 'sqlite', DATABASE_URL: 'file:x.db' };
    const env = { ...base, STORAGE_DRIVER: 'azure', AZURE_STORAGE_ACCOUNT: 'agfiles', AZURE_STORAGE_KEY: DEV.key, AZURE_STORAGE_CONTAINER: 'artifacts' };
    expect(loadConfig(env).storage).toEqual({ driver: 'azure', account: 'agfiles', key: DEV.key, container: 'artifacts', endpoint: 'https://agfiles.blob.core.windows.net', prefix: '' });
    expect(loadConfig({ ...env, AZURE_STORAGE_ENDPOINT: 'http://azurite:10000/devstoreaccount1/', AZURE_STORAGE_PREFIX: 'prod/' }).storage)
      .toMatchObject({ endpoint: 'http://azurite:10000/devstoreaccount1', prefix: 'prod/' });
    expect(() => loadConfig({ ...base, STORAGE_DRIVER: 'azure', AZURE_STORAGE_ACCOUNT: 'Bad_Name', AZURE_STORAGE_KEY: 'not base64!', AZURE_STORAGE_CONTAINER: 'a--b' }))
      .toThrow(/AZURE_STORAGE_ACCOUNT: 3-24[\s\S]*AZURE_STORAGE_KEY: the base64[\s\S]*AZURE_STORAGE_CONTAINER: 3-63/);
    expect(() => loadConfig({ ...env, AZURE_STORAGE_ENDPOINT: 'https://agfiles.blob.core.windows.net/?sv=2021&sig=x' })).toThrow(/no SAS URLs/);
    for (const prefix of ['../', 'a', '.x/']) expect(() => loadConfig({ ...env, AZURE_STORAGE_PREFIX: prefix })).toThrow(/AZURE_STORAGE_PREFIX/);
    expect(openBlobStore(loadConfig(env).storage)).toHaveProperty('check');
  });
});

describe('the app on Azure', () => {
  let ctx: Ctx;
  let cleanup: () => Promise<void>;
  beforeEach(async () => {
    ({ ctx, cleanup } = await testCtx({ storage: cfg }));
    const s = seed(ctx.db);
    await s.user('m');
    await s.entity('e1', 'm');
    await s.member('e1', 'm', 'admin');
  });
  afterEach(async () => cleanup());

  it('publishes, reports ready, GC keeps referenced blobs, and backup reads through the container', async () => {
    await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'T', kind: 'html', files: [{ path: 'index.html', content: '<p>kept</p>', encoding: 'utf8' }] });
    const orphan = await ctx.blobs.put(text('orphan'));
    for (const b of az.blobs.values()) b.modified = new Date(Date.now() - 2 * 3600_000);
    expect((await readiness(ctx)).checks.storage).toBe(true);
    expect((await runGc(ctx)).deletedBlobs).toBe(1);
    expect(await ctx.blobs.has(orphan)).toBe(false);
    expect(az.blobs.size).toBe(1);
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-azbk-')), 'b');
    expect((await backup(ctx, dir)).files).toBe(1);
  });
});

/** The same calls against Azurite (the open-source emulator): checks the signing and XML against the real service. */
describe.runIf(process.env.AZURITE_BLOB_URL)('against Azurite', () => {
  it('container, put, get, list, conditional delete, readiness', async () => {
    const endpoint = process.env.AZURITE_BLOB_URL!; // e.g. http://127.0.0.1:10000/devstoreaccount1
    const container = `t${crypto.randomBytes(6).toString('hex')}`;
    const url = new URL(`${endpoint}/${container}?restype=container`);
    const headers: Record<string, string> = { 'x-ms-date': new Date().toUTCString(), 'x-ms-version': '2021-12-02', 'content-length': '0' };
    headers.authorization = sharedKey(DEV.account, DEV.key, { method: 'PUT', url, headers });
    expect((await fetch(url, { method: 'PUT', headers })).status).toBe(201);

    const store = createAzureBlobStore({ driver: 'azure', ...DEV, container, endpoint, prefix: 'ag/' });
    await store.check();
    const sha = await store.put(text('hello azurite'));
    expect(new TextDecoder().decode((await store.get(sha))!)).toBe('hello azurite');
    expect(await store.has(sha)).toBe(true);
    const listed = [];
    for await (const b of store.list()) listed.push(b);
    expect(listed).toEqual([{ sha, mtimeMs: expect.any(Number) }]);
    expect(await store.deleteIfStale(sha, Date.now() - 3600_000)).toBe(false); // fresh: 412 from the service
    expect(await store.deleteIfStale(sha, Date.now() + 3600_000)).toBe(true);
    expect(await store.has(sha)).toBe(false);
    expect(await store.get('0'.repeat(64))).toBeNull();
  });
});
