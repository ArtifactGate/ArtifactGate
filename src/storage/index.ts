import type { Config } from '@/config';
import type { BlobStore } from './blob-store';
import { createBlobStore as createLocalBlobStore } from './local-blob-store';
import { createS3BlobStore } from './s3-blob-store';

/** The blob store STORAGE_DRIVER asks for. */
export function openBlobStore(cfg: Config['storage']): BlobStore {
  return cfg.driver === 's3' ? createS3BlobStore(cfg) : createLocalBlobStore(cfg);
}
