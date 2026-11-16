import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '@/config';
import { assertSha, type BlobStore } from './blob-store';

// ponytail: local disk only; S3/GCS/Azure drivers are TODO behind the same BlobStore interface.
export function createBlobStore(cfg: Config['storage']): BlobStore {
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
      await fs.writeFile(tmp, bytes);
      await fs.rename(tmp, target); // atomic within one directory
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
          if (!/^[0-9a-f]{64}$/.test(name)) continue; // skips *.tmp files from in-flight writes
          const st = await fs.stat(path.join(root, d, name));
          yield { sha: name, mtimeMs: st.mtimeMs };
        }
      }
    },
    async delete(sha) {
      assertSha(sha);
      await fs.rm(fileFor(sha), { force: true });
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
