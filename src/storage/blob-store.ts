/** Content-addressed, immutable blob storage. Keys are lowercase sha256 hex. */
export interface BlobStore {
  put(bytes: Uint8Array): Promise<string>;
  get(sha: string): Promise<Uint8Array | null>;
  has(sha: string): Promise<boolean>;
}

const SHA = /^[0-9a-f]{64}$/;
export function assertSha(sha: string): void {
  if (!SHA.test(sha)) throw new Error(`invalid sha256: ${JSON.stringify(sha).slice(0, 80)}`);
}
