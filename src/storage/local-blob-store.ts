import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '@/config';
import { assertSha, type BlobStore } from './blob-store';

async function syncDir(dir: string): Promise<void> {
  const d = await fs.open(dir, 'r').catch(() => null); // not every platform can open a directory
  if (!d) return;
  try {
    await d.sync().catch(() => {});
  } finally {
    await d.close();
  }
}

// Other drivers behind the same BlobStore interface: s3-blob-store.ts (S3, Google Cloud Storage), azure-blob-store.ts.
export function createBlobStore(cfg: Extract<Config['storage'], { driver: 'local' }>): BlobStore {
  const root = path.resolve(cfg.path);
  const fileFor = (sha: string) => path.join(root, sha.slice(0, 2), sha);

  return {
    async put(bytes) {
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const target = fileFor(sha);
      try {
        const now = new Date();
        await fs.utimes(target, now, now); // already stored; refresh mtime so GC's 1 h grace covers this upload too
        return sha;
      } catch {}
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      // Durable before visible: data fsynced before the rename, the folder entry fsynced after it. A power loss
      // never leaves a committed version pointing at an empty or partial file.
      const fh = await fs.open(tmp, 'w');
      try {
        await fh.writeFile(bytes);
        await fh.sync();
      } finally {
        await fh.close();
      }
      await fs.rename(tmp, target); // atomic within one directory
      await syncDir(path.dirname(target));
      return sha;
    },
    async get(sha) {
      assertSha(sha);
      try {
        return new Uint8Array(await fs.readFile(fileFor(sha)));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
    },
    async *list() {
      let dirs: string[];
      try {
        dirs = await fs.readdir(root);
      } catch {
        return;
      }
      for (const d of dirs) {
        if (!/^[0-9a-f]{2}$/.test(d)) continue;
        for (const name of await fs.readdir(path.join(root, d))) {
          if (!/^[0-9a-f]{64}$/.test(name)) continue; // skips *.tmp / *.gc files from in-flight writes and deletes
          const st = await fs.stat(path.join(root, d, name));
          yield { sha: name, mtimeMs: st.mtimeMs };
        }
      }
    },
    async delete(sha) {
      assertSha(sha);
      await fs.rm(fileFor(sha), { force: true });
    },
    // While the file is set aside (milliseconds) get/has miss it; it is unreferenced by then, and a version that
    // references it again went through put → utimes, which this method sees and restores.
    async deleteIfStale(sha, cutoffMs) {
      assertSha(sha);
      const target = fileFor(sha);
      // Move it aside first (atomic). A put racing with us either refreshed the mtime before the move (seen below,
      // moved back) or finds no file afterwards and writes a fresh copy; it never returns a sha we then delete.
      const aside = `${target}.${crypto.randomBytes(6).toString('hex')}.gc`;
      try {
        await fs.rename(target, aside);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw e;
      }
      if ((await fs.stat(aside)).mtimeMs >= cutoffMs) {
        // Re-put meanwhile: put it back. If a put already wrote a fresh copy, overwriting it is harmless (same
        // content, same sha); rename works on every filesystem (no hard links needed).
        await fs.rename(aside, target);
        return false;
      }
      await fs.rm(aside, { force: true });
      return true;
    },
    async sweepLeftovers(cutoffMs) {
      // After a crash: a `.gc` file whose blob is missing goes back (a concurrent put may have needed it), any other
      // `.gc` file is a finished delete; `.tmp` files older than the cutoff are abandoned writes.
      let dirs: string[];
      try {
        dirs = await fs.readdir(root);
      } catch {
        return;
      }
      for (const d of dirs) {
        if (!/^[0-9a-f]{2}$/.test(d)) continue;
        for (const name of await fs.readdir(path.join(root, d))) {
          const m = /^([0-9a-f]{64})\.[0-9a-f]+\.(gc|tmp)$/.exec(name);
          if (!m) continue;
          const file = path.join(root, d, name);
          if (m[2] === 'gc') {
            const target = path.join(root, d, m[1]);
            const missing = await fs.access(target).then(() => false, () => true);
            if (missing) await fs.rename(file, target).catch(() => {});
            else await fs.rm(file, { force: true });
          } else {
            const st = await fs.stat(file).catch(() => null);
            if (st && st.mtimeMs < cutoffMs) await fs.rm(file, { force: true });
          }
        }
      }
    },
    async has(sha) {
      assertSha(sha);
      try {
        await fs.access(fileFor(sha));
        return true;
      } catch {
        return false;
      }
    },
  };
}
