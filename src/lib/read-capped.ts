/**
 * Reads the body but stops at `limit` bytes. Returns null when it's over. With `past`, a body that turns out bigger
 * than `past.bytes` must get `past.enter()` to agree before reading on (else `'busy'`): small bodies never ask.
 */
export async function readCapped(req: Request, limit: number): Promise<Buffer | null>;
export async function readCapped(req: Request, limit: number, past: { bytes: number; enter: () => boolean }): Promise<Buffer | null | 'busy'>;
export async function readCapped(req: Request, limit: number, past?: { bytes: number; enter: () => boolean }): Promise<Buffer | null | 'busy'> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > limit) return null;
  let entered = false;
  const enter = () => (entered = entered || !past || past.enter());
  if (past && declared > past.bytes && !enter()) return 'busy';
  if (!req.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit || (past && size > past.bytes && !enter())) {
      await reader.cancel();
      return size > limit ? null : 'busy';
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
