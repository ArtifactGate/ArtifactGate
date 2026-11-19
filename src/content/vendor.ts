import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// ponytail: read from node_modules next to the app (pnpm start). A standalone/Docker build must copy this file in too.
const MERMAID = path.join(process.cwd(), 'node_modules', 'mermaid', 'dist', 'mermaid.min.js');

let mermaid: Promise<{ bytes: Uint8Array; hash: string }> | undefined;

/** The self-hosted mermaid bundle (classic script, sets global `mermaid`) and a content hash for cache-busting URLs. */
export function mermaidAsset(): Promise<{ bytes: Uint8Array; hash: string }> {
  mermaid ??= fs.readFile(MERMAID).then((bytes) => ({ bytes, hash: crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16) }));
  mermaid.catch(() => { mermaid = undefined; }); // retry after a failed read
  return mermaid;
}
