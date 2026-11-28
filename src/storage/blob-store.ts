/** Content-addressed, immutable blob storage. Keys are lowercase sha256 hex. */
export interface BlobStore {
  put(bytes: Uint8Array): Promise<string>;
  get(sha: string): Promise<Uint8Array | null>;
  has(sha: string): Promise<boolean>;
  /** Every stored blob with its write time (used by GC). */
  list(): AsyncIterable<{ sha: string; mtimeMs: number }>;
  delete(sha: string): Promise<void>;
  /**
   * GC delete: removes the blob only if it wasn't written or re-put (mtime) after `cutoffMs`. Local disk checks this
   * atomically against a concurrent `put` of the same content; S3 can't (see s3-blob-store.ts). Returns whether it
   * was deleted.
   */
  deleteIfStale(sha: string, cutoffMs: number): Promise<boolean>;
  /**
   * True when `deleteIfStale` can lose a `put` of the same content that lands while it runs (S3: HEAD, then DELETE).
   * GC and publishes then follow the `blob_deletions` protocol in src/jobs/gc.ts.
   */
  readonly racyDelete?: boolean;
  /** Repairs what a crash mid-write / mid-delete left behind (run at the start of GC). */
  sweepLeftovers(cutoffMs: number): Promise<void>;
  /** Optional readiness probe beyond `has` (S3: bucket exists and is listable). Throws when not ready. */
  check?(): Promise<void>;
}

const SHA = /^[0-9a-f]{64}$/;
export function assertSha(sha: string): void {
  if (!SHA.test(sha)) throw new Error(`invalid sha256: ${JSON.stringify(sha).slice(0, 80)}`);
}
