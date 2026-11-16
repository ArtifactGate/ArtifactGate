import { beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBlobStore } from '@/storage/local-blob-store';
import type { BlobStore } from '@/storage/blob-store';

let dir: string;
let store: BlobStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-blobs-'));
  store = createBlobStore({ driver: 'local', path: dir });
});

const bytes = (s: string) => new TextEncoder().encode(s);
const countFiles = (d: string): number =>
  fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(path.join(d, e.name)) : 1), 0);

describe('local blob store', () => {
  it('put returns sha256 hex of content', async () => {
    const sha = await store.put(bytes('hello'));
    expect(sha).toBe(crypto.createHash('sha256').update('hello').digest('hex'));
  });

  it('get returns same bytes', async () => {
    const sha = await store.put(bytes('<h1>hi</h1>'));
    expect(new TextDecoder().decode((await store.get(sha))!)).toBe('<h1>hi</h1>');
    expect(await store.has(sha)).toBe(true);
  });

  it('put twice same content writes one file', async () => {
    await store.put(bytes('same'));
    await store.put(bytes('same'));
    expect(countFiles(dir)).toBe(1);
  });

  it('get unknown sha returns null', async () => {
    expect(await store.get('a'.repeat(64))).toBeNull();
    expect(await store.has('a'.repeat(64))).toBe(false);
  });

  it('get rejects non-hex sha (no path escape)', async () => {
    await expect(store.get('../../etc/passwd')).rejects.toThrow(/invalid sha/i);
    await expect(store.has('A'.repeat(64))).rejects.toThrow(/invalid sha/i);
  });
});
