import type { Config } from '@/config';
import type { BlobStore } from './blob-store';
import { createBlobStore as createLocalBlobStore } from './local-blob-store';
import { createS3BlobStore } from './s3-blob-store';
import { createAzureBlobStore } from './azure-blob-store';

/** The blob store STORAGE_DRIVER asks for. */
export function openBlobStore(cfg: Config['storage']): BlobStore {
  if (cfg.driver === 's3') return createS3BlobStore(cfg);
  if (cfg.driver === 'azure') return createAzureBlobStore(cfg);
  return createLocalBlobStore(cfg);
}
