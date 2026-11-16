/** Content-addressed, immutable blob storage. Keys are lowercase sha256 hex. */
export interface BlobStore {
  put(bytes: Uint8Array): Promise<string>;
  get(sha: string): Promise<Uint8Array | null>;
  has(sha: string): Promise<boolean>;
  /** Every stored blob with its write time (used by GC). */
  list(): AsyncIterable<{ sha: string; mtimeMs: number }>;
  delete(sha: string): Promise<void>;
}

const SHA = /^[0-9a-f]{64}$/;
export function assertSha(sha: string): void {
  if (!SHA.test(sha)) throw new Error(`invalid sha256: ${JSON.stringify(sha).slice(0, 80)}`);
}
