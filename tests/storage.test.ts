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

  it('deleteIfStale deletes an old blob, keeps one re-put after the cutoff, and leaves no side files', async () => {
    const old = await store.put(bytes('old'));
    const file = path.join(dir, old.slice(0, 2), old);
    const past = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(file, past, past);
    const cutoff = Date.now() - 3600_000;
    expect(await store.deleteIfStale(old, cutoff)).toBe(true);
    expect(await store.has(old)).toBe(false);
    expect(await store.deleteIfStale(old, cutoff)).toBe(false); // already gone

    const kept = await store.put(bytes('kept'));
    expect(await store.deleteIfStale(kept, cutoff)).toBe(false); // written after the cutoff
    expect(await store.get(kept)).toEqual(bytes('kept'));
    expect(countFiles(dir)).toBe(1);
  });

  it('GC racing a re-upload: the blob survives when the upload refreshed it after GC listed it', async () => {
    const sha = await store.put(bytes('shared'));
    const file = path.join(dir, sha.slice(0, 2), sha);
    const past = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(file, past, past);
    const listed = [];
    for await (const b of store.list()) listed.push(b); // GC sees it as old…
    expect(Date.now() - listed[0].mtimeMs).toBeGreaterThan(3600_000);
    await store.put(bytes('shared')); // …then an upload of the same content refreshes it…
    expect(await store.deleteIfStale(sha, Date.now() - 3600_000)).toBe(false); // …so GC must not delete it
    expect(await store.get(sha)).toEqual(bytes('shared'));
  });

  it('put leaves no temporary files behind', async () => {
    await store.put(bytes('a'));
    await store.put(bytes('b'));
    expect(countFiles(dir)).toBe(2);
  });

  it('sweepLeftovers puts back a .gc blob whose file is missing, drops redundant .gc and old .tmp files', async () => {
    const sha = await store.put(bytes('needed'));
    const d = path.join(dir, sha.slice(0, 2));
    fs.renameSync(path.join(d, sha), path.join(d, `${sha}.abcdef.gc`)); // crash right after moving it aside
    const other = await store.put(bytes('other'));
    fs.copyFileSync(path.join(d === path.join(dir, other.slice(0, 2)) ? d : path.join(dir, other.slice(0, 2)), other), path.join(dir, other.slice(0, 2), `${other}.123456.gc`));
    const tmp = path.join(dir, other.slice(0, 2), `${other}.aaaaaa.tmp`);
    fs.writeFileSync(tmp, 'half');
    const past = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(tmp, past, past);
    await store.sweepLeftovers(Date.now() - 3600_000);
    expect(await store.get(sha)).toEqual(bytes('needed'));
    expect(await store.get(other)).toEqual(bytes('other'));
    expect(countFiles(dir)).toBe(2);
  });
});
