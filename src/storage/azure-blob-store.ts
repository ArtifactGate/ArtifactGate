import crypto from 'node:crypto';
import { assertSha, type BlobStore } from './blob-store';

export type AzureConfig = {
  driver: 'azure'; account: string; key: string; container: string; endpoint: string; prefix: string;
};

const API_VERSION = '2021-12-02';
const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = { body: 60_000, small: 15_000 };

class AzureError extends Error {
  constructor(message: string, readonly retry: boolean) { super(message); }
}

/**
 * Azure Blob Storage request signing ("Shared Key"), from the documented string-to-sign:
 * https://learn.microsoft.com/rest/api/storageservices/authorize-with-shared-key. The resource is `/<account><path>`;
 * with an emulator's path-style URL (`http://127.0.0.1:10000/devstoreaccount1/…`) the path already starts with the
 * account, so it appears twice, as the service expects.
 */
export function sharedKey(account: string, key: string, req: { method: string; url: URL; headers: Record<string, string> }): string {
  const h = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
  const length = h['content-length'] && h['content-length'] !== '0' ? h['content-length'] : '';
  const msHeaders = Object.keys(h).filter((k) => k.startsWith('x-ms-')).sort().map((k) => `${k}:${h[k].trim()}\n`).join('');
  const params = new Map<string, string[]>();
  for (const [k, v] of req.url.searchParams) params.set(k.toLowerCase(), [...(params.get(k.toLowerCase()) ?? []), v]);
  const query = [...params.keys()].sort().map((k) => `\n${k}:${params.get(k)!.sort().join(',')}`).join('');
  const toSign = [
    req.method, h['content-encoding'] ?? '', h['content-language'] ?? '', length, h['content-md5'] ?? '', h['content-type'] ?? '',
    '', h['if-modified-since'] ?? '', h['if-match'] ?? '', h['if-none-match'] ?? '', h['if-unmodified-since'] ?? '', h.range ?? '',
  ].join('\n') + `\n${msHeaders}/${account}${req.url.pathname}${query}`;
  return `SharedKey ${account}:${crypto.createHmac('sha256', Buffer.from(key, 'base64')).update(toSign, 'utf8').digest('base64')}`;
}

/**
 * Azure Blob Storage (or Azurite, the open-source emulator) over plain `fetch` + Shared Key: no SDK. Block blobs at
 * `<prefix><sha[0:2]>/<sha>` in one container. Unlike S3, Azure deletes conditionally: GC's `deleteIfStale` sends
 * `If-Unmodified-Since`, so a re-put of the same content racing the delete always wins (no HEAD→DELETE gap).
 */
export function createAzureBlobStore(cfg: AzureConfig, doFetch: typeof fetch = fetch): BlobStore & { check(): Promise<void> } {
  const base = `${cfg.endpoint.replace(/\/+$/, '')}/${encodeURIComponent(cfg.container)}`;
  const keyFor = (sha: string) => `${cfg.prefix}${sha.slice(0, 2)}/${sha}`;
  const urlFor = (key: string) => new URL(`${base}/${key.split('/').map(encodeURIComponent).join('/')}`);
  const listUrl = (q: Record<string, string>) => new URL(`${base}?${new URLSearchParams({ restype: 'container', comp: 'list', prefix: cfg.prefix, ...q })}`);

  async function send(method: string, url: URL, opts: { body?: Uint8Array; headers?: Record<string, string> } = {}): Promise<Response> {
    let last: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const headers: Record<string, string> = {
          'x-ms-date': new Date().toUTCString(), 'x-ms-version': API_VERSION, ...opts.headers,
          ...(opts.body ? { 'content-length': String(opts.body.length) } : {}),
        };
        headers.authorization = sharedKey(cfg.account, cfg.key, { method, url, headers });
        const res = await doFetch(url, {
          method, headers, body: opts.body as BodyInit | undefined, redirect: 'manual',
          signal: AbortSignal.timeout(method === 'PUT' || (method === 'GET' && !url.searchParams.has('comp')) ? TIMEOUT_MS.body : TIMEOUT_MS.small),
        });
        if (res.status >= 300 && res.status < 400) {
          await res.arrayBuffer().catch(() => {});
          throw new AzureError(`Azure ${method}: HTTP ${res.status} redirect; check AZURE_STORAGE_ENDPOINT`, false);
        }
        if (res.status < 500 && res.status !== 429 || res.status === 501) return res;
        last = new AzureError(`Azure ${method} ${url.pathname}: HTTP ${res.status}`, true);
        await res.arrayBuffer().catch(() => {});
      } catch (e) {
        if (e instanceof AzureError && !e.retry) throw e;
        last = e;
      }
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, 100 * 4 ** (attempt - 1)));
    }
    throw last;
  }
  const code = (res: Response) => res.headers.get('x-ms-error-code');
  const fail = async (what: string, res: Response): Promise<never> => {
    const c = code(res) ?? /<Code>([^<]{1,100})<\/Code>/.exec(await res.text().catch(() => ''))?.[1];
    throw new Error(`Azure ${what}: HTTP ${res.status}${c ? ` ${c}` : ''}`);
  };
  const drain = (res: Response) => res.arrayBuffer().catch(() => {});

  return {
    async put(bytes) {
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const res = await send('PUT', urlFor(keyFor(sha)), { body: bytes, headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': 'application/octet-stream' } });
      if (!res.ok) await fail('put', res);
      await drain(res);
      return sha;
    },
    async get(sha) {
      assertSha(sha);
      const res = await send('GET', urlFor(keyFor(sha)));
      if (res.status === 404) {
        await drain(res);
        // Only a missing blob is "missing": a missing container is a configuration error.
        if (code(res) && code(res) !== 'BlobNotFound') throw new Error(`Azure get: HTTP 404 ${code(res)}`);
        return null;
      }
      if (!res.ok) await fail('get', res);
      return new Uint8Array(await res.arrayBuffer());
    },
    async has(sha) {
      assertSha(sha);
      const res = await send('HEAD', urlFor(keyFor(sha)));
      await drain(res);
      if (res.status === 404) {
        if (code(res) && code(res) !== 'BlobNotFound') throw new Error(`Azure head: HTTP 404 ${code(res)}`);
        return false;
      }
      if (!res.ok) await fail('head', res);
      return true;
    },
    /** Readiness: the container exists and the key may list it. */
    async check() {
      const res = await send('GET', listUrl({ maxresults: '1' }));
      if (!res.ok) await fail('list', res);
      await drain(res);
    },
    async *list() {
      let marker = '';
      do {
        const res = await send('GET', listUrl(marker ? { marker } : {}));
        if (!res.ok) await fail('list', res);
        const xml = await res.text();
        for (const m of xml.matchAll(/<Blob>([\s\S]*?)<\/Blob>/g)) {
          const name = xmlText(/<Name>([^<]*)<\/Name>/.exec(m[1])?.[1]);
          const modified = /<Last-Modified>([^<]*)<\/Last-Modified>/.exec(m[1])?.[1];
          const sha = name?.startsWith(cfg.prefix) ? /^([0-9a-f]{2})\/([0-9a-f]{64})$/.exec(name.slice(cfg.prefix.length)) : null;
          if (sha && sha[2].startsWith(sha[1]) && modified) yield { sha: sha[2], mtimeMs: Date.parse(modified) };
        }
        marker = xmlText(/<NextMarker>([^<]*)<\/NextMarker>/.exec(xml)?.[1]) ?? '';
      } while (marker);
    },
    async delete(sha) {
      assertSha(sha);
      const res = await send('DELETE', urlFor(keyFor(sha)));
      await drain(res);
      if (!res.ok && res.status !== 404) await fail('delete', res);
    },
    async deleteIfStale(sha, cutoffMs) {
      assertSha(sha);
      // Last-Modified has 1 s resolution: anything in the cutoff's second counts as fresh (same rule as S3 and disk).
      const before = new Date(Math.floor((cutoffMs - 1000) / 1000) * 1000).toUTCString();
      const res = await send('DELETE', urlFor(keyFor(sha)), { headers: { 'if-unmodified-since': before } });
      await drain(res);
      if (res.status === 412 || res.status === 404) return false; // written since, or gone
      if (!res.ok) await fail('delete', res);
      return true;
    },
    async sweepLeftovers() {
      // Nothing to repair: block blob PUTs are atomic and there are no temp or set-aside blobs.
    },
  };
}

const xmlText = (s: string | undefined) => s?.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]);
