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
        await fs.access(target);
        return sha; // content-addressed: already stored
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
