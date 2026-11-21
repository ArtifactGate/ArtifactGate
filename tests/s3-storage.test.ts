import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@/config';
import { publishArtifact } from '@/domain/artifacts';
import type { Ctx } from '@/domain/ctx';
import { readiness } from '@/ops/health';
import { runGc } from '@/jobs/gc';
import { backup, restoreBackup } from '@/jobs/backup';
import { openBlobStore } from '@/storage';
import { createS3BlobStore, type S3Config } from '@/storage/s3-blob-store';
import { EMPTY_SHA256, signV4 } from '@/storage/sigv4';
import { fakeS3 } from './helpers/fake-s3';
import { seed, testCtx } from './helpers/seed';

const creds = { bucket: 'ag-test', accessKeyId: 'AKIDTEST', secretAccessKey: 'secret/KEY+test' };
let s3: Awaited<ReturnType<typeof fakeS3>>;
let cfg: S3Config;
beforeEach(async () => {
  s3 = await fakeS3({ ...creds, pageSize: 2 });
  cfg = { driver: 's3', endpoint: s3.endpoint, bucket: creds.bucket, region: 'us-east-1', accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey, prefix: 'ag/', pathStyle: true };
});
afterEach(async () => s3.close());

describe('SigV4', () => {
  it('matches the AWS published examples', () => {
    const vanilla = signV4({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service' },
      { method: 'GET', url: new URL('https://example.amazonaws.com/'), payloadHash: EMPTY_SHA256, now: new Date('2015-08-30T12:36:00Z') });
    expect(vanilla.authorization).toMatch(/Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31$/);
    const s3get = signV4({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 's3' },
      { method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), headers: { range: 'bytes=0-9' }, payloadHash: EMPTY_SHA256, now: new Date('2013-05-24T00:00:00Z') });
    expect(s3get.authorization).toMatch(/Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  });
});

describe('S3 blob store', () => {
  it('put/get/has/delete under the prefix; list pages through everything', async () => {
    const store = createS3BlobStore(cfg);
    const shas = [];
    for (const s of ['a', 'b', 'c', 'd', 'e']) shas.push(await store.put(new TextEncoder().encode(s)));
    expect([...s3.objects.keys()].every((k) => /^ag\/[0-9a-f]{2}\/[0-9a-f]{64}$/.test(k))).toBe(true);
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

  it('GC deletes only objects older than the cutoff; retries 5xx; a wrong secret is an error, not "missing"', async () => {
    const store = createS3BlobStore(cfg);
    const sha = await store.put(new Uint8Array([1, 2, 3]));
    expect(await store.deleteIfStale(sha, Date.now() - 3600_000)).toBe(false); // fresh
    s3.objects.get(`ag/${sha.slice(0, 2)}/${sha}`)!.modified = new Date(Date.now() - 2 * 3600_000);
    s3.state.failNext = 2;
    expect(await store.deleteIfStale(sha, Date.now() - 3600_000)).toBe(true);
    expect(s3.objects.size).toBe(0);
    const bad = createS3BlobStore({ ...cfg, secretAccessKey: 'wrong' });
    await expect(bad.has(sha)).rejects.toThrow(/HTTP 403/);
    expect((await (async () => { s3.state.failNext = 5; return store.has(sha).catch((e: Error) => e.message); })())).toMatch(/HTTP 503/);
  });

  it('config: STORAGE_DRIVER=s3 reads S3_* and checks them', () => {
    const base = { APP_URL: 'http://localhost:3000', CONTENT_DOMAIN: 'c.localhost', APP_SECRET: 'x'.repeat(32), DB_DIALECT: 'sqlite', DATABASE_URL: 'file:x.db' };
    const c = loadConfig({ ...base, STORAGE_DRIVER: 's3', S3_ENDPOINT: 'http://minio:9000/', S3_BUCKET: 'ag-files', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', S3_PREFIX: 'prod/' });
    expect(c.storage).toEqual({ driver: 's3', endpoint: 'http://minio:9000', bucket: 'ag-files', region: 'us-east-1', accessKeyId: 'k', secretAccessKey: 's', prefix: 'prod/', pathStyle: true });
    expect(() => loadConfig({ ...base, STORAGE_DRIVER: 's3', S3_ENDPOINT: 'minio', S3_BUCKET: 'Bad_Bucket', S3_PREFIX: 'x' })).toThrow(/S3_ENDPOINT[\s\S]*S3_BUCKET: 3-63[\s\S]*S3_PREFIX[\s\S]*S3_ACCESS_KEY_ID: required/);
    expect(() => loadConfig({ ...base, STORAGE_DRIVER: 'gcs' })).toThrow(/use local or s3/);
  });
});

describe('the app on S3', () => {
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

  it('publishes, reports ready, GC keeps referenced objects, and backup/restore goes through the bucket', async () => {
    await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', title: 'T', kind: 'html', files: [{ path: 'index.html', content: '<p>kept</p>', encoding: 'utf8' }] });
    const orphan = await ctx.blobs.put(new TextEncoder().encode('orphan'));
    for (const o of s3.objects.values()) o.modified = new Date(Date.now() - 2 * 3600_000);
    expect((await readiness(ctx)).checks.storage).toBe(true);
    expect((await runGc(ctx)).deletedBlobs).toBe(1);
    expect(await ctx.blobs.has(orphan)).toBe(false);
    expect(s3.objects.size).toBe(1);

    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ag-s3bk-')), 'b');
    expect((await backup(ctx, dir)).files).toBe(1);
    if (ctx.config.db.dialect !== 'sqlite') return; // a Postgres restore would reset the test schema itself
    s3.objects.clear();
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-s3rs-'));
    await restoreBackup({ ...ctx.config, db: { dialect: 'sqlite', url: `file:${path.join(fresh, 'r.db')}` } }, dir);
    expect(s3.objects.size).toBe(1);
    expect(openBlobStore(cfg)).toBeTruthy();
  });

  it('readiness fails when the bucket refuses us', async () => {
    const bad = { ...ctx, blobs: createS3BlobStore({ ...cfg, secretAccessKey: 'wrong' }) };
    expect((await readiness(bad, { timeoutMs: 2000 })).checks.storage).toBe(false);
  });
});
