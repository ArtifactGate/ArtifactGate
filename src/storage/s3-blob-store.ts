import crypto from 'node:crypto';
import { assertSha, type BlobStore } from './blob-store';
import { EMPTY_SHA256, signV4, uriEncode } from './sigv4';

export type S3Config = {
  driver: 's3'; endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string;
  prefix: string; pathStyle: boolean;
};

const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = { body: 60_000, small: 15_000 }; // per attempt: GET/PUT carry files, the rest are tiny
/** HEAD→DELETE must be quick: past this, a concurrent re-put may have slipped in, so GC keeps the object. */
const STALE_CHECK_MAX_MS = 5_000;

class S3Error extends Error {
  constructor(message: string, readonly retry: boolean) { super(message); }
}

/**
 * S3-compatible blob store (AWS S3, MinIO, Garage, Ceph RGW, R2, …) over plain `fetch` + SigV4: no SDK.
 * Objects live at `<prefix><sha[0:2]>/<sha>`. S3 has no atomic rename, so the local store's move-aside dance has
 * no equivalent: `put` always writes the whole object (refreshing LastModified, which is what GC's grace looks at)
 * and `deleteIfStale` is HEAD (fresh → keep) then DELETE, skipped when the two are more than 5 s apart.
 * ponytail: a put of the same bytes landing inside that HEAD→DELETE gap (content unreferenced for 30+ days and an
 * hour old, republished in the same seconds GC looks at it) loses the object. A conditional delete on
 * LastModified (`x-amz-if-match-last-modified-time`) would close it where stores support it.
 */
export function createS3BlobStore(cfg: S3Config, doFetch: typeof fetch = fetch): BlobStore & { check(): Promise<void> } {
  const endpoint = new URL(cfg.endpoint);
  const creds = { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region, service: 's3' };
  const base = cfg.pathStyle
    ? `${endpoint.origin}${endpoint.pathname.replace(/\/+$/, '')}/${uriEncode(cfg.bucket)}`
    : `${endpoint.protocol}//${cfg.bucket}.${endpoint.host}${endpoint.pathname.replace(/\/+$/, '')}`;
  const keyFor = (sha: string) => `${cfg.prefix}${sha.slice(0, 2)}/${sha}`;
  const urlFor = (key: string) => new URL(`${base}/${key.split('/').map(uriEncode).join('/')}`);
  const listUrl = (q: Record<string, string>) => new URL(`${base}/?${new URLSearchParams({ 'list-type': '2', prefix: cfg.prefix, ...q })}`);

  async function send(method: string, url: URL, body?: { bytes: Uint8Array; sha256: string }, headers: Record<string, string> = {}): Promise<Response> {
    let last: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await doFetch(url, {
          method, redirect: 'manual', body: body?.bytes as BodyInit | undefined,
          signal: AbortSignal.timeout(method === 'GET' && !url.searchParams.has('list-type') || method === 'PUT' ? TIMEOUT_MS.body : TIMEOUT_MS.small),
          headers: signV4(creds, { method, url, payloadHash: body?.sha256 ?? EMPTY_SHA256, headers: { ...headers, ...(body ? { 'content-length': String(body.bytes.length) } : {}) } }),
        });
        if (res.status >= 300 && res.status < 400) {
          // Wrong region or addressing style on AWS: say so instead of following (and re-signing) somewhere else.
          const region = res.headers.get('x-amz-bucket-region');
          await res.arrayBuffer().catch(() => {});
          throw new S3Error(`S3 ${method}: HTTP ${res.status} redirect${region ? `; the bucket is in ${region}: set S3_REGION (and an endpoint in that region)` : '; check S3_ENDPOINT, S3_REGION and S3_PATH_STYLE'}`, false);
        }
        if (res.status < 500 && res.status !== 429 || res.status === 501) return res;
        last = new S3Error(`S3 ${method} ${url.pathname}: HTTP ${res.status}`, true);
        await res.arrayBuffer().catch(() => {});
      } catch (e) {
        if (e instanceof S3Error && !e.retry) throw e;
        last = e;
      }
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, 100 * 4 ** (attempt - 1)));
    }
    throw last;
  }
  const fail = async (what: string, res: Response): Promise<never> => {
    const text = await res.text().catch(() => '');
    const code = /<Code>([^<]{1,100})<\/Code>/.exec(text)?.[1];
    throw new Error(`S3 ${what}: HTTP ${res.status}${code ? ` ${code}` : ''}`);
  };

  return {
    async put(bytes) {
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const res = await send('PUT', urlFor(keyFor(sha)), { bytes, sha256: sha }, { 'content-type': 'application/octet-stream' });
      if (!res.ok) await fail('put', res);
      await res.arrayBuffer().catch(() => {});
      return sha;
    },
    async get(sha) {
      assertSha(sha);
      const res = await send('GET', urlFor(keyFor(sha)));
      if (res.status === 404) {
        // Only a missing key is "missing": a missing bucket (NoSuchBucket) is a configuration error.
        const code = /<Code>([^<]{1,100})<\/Code>/.exec(await res.text().catch(() => ''))?.[1];
        if (code && code !== 'NoSuchKey') throw new Error(`S3 get: HTTP 404 ${code}`);
        return null;
      }
      if (!res.ok) await fail('get', res);
      return new Uint8Array(await res.arrayBuffer());
    },
    async has(sha) {
      assertSha(sha);
      const res = await send('HEAD', urlFor(keyFor(sha)));
      if (res.status === 404) return false;
      if (!res.ok) await fail('head', res);
      return true;
    },
    /** Readiness: the bucket exists and we may list it (GC needs ListBucket; without it AWS answers 403 for missing keys). */
    async check() {
      const res = await send('GET', listUrl({ 'max-keys': '1' }));
      if (!res.ok) await fail('list', res);
      await res.arrayBuffer().catch(() => {});
    },
    async *list() {
      let token: string | undefined;
      do {
        const res = await send('GET', listUrl(token ? { 'continuation-token': token } : {}));
        if (!res.ok) await fail('list', res);
        const xml = await res.text();
        for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = xmlText(/<Key>([^<]*)<\/Key>/.exec(m[1])?.[1]);
          const modified = /<LastModified>([^<]*)<\/LastModified>/.exec(m[1])?.[1];
          const sha = key?.startsWith(cfg.prefix) ? /^([0-9a-f]{2})\/([0-9a-f]{64})$/.exec(key.slice(cfg.prefix.length)) : null;
          if (sha && sha[2].startsWith(sha[1]) && modified) yield { sha: sha[2], mtimeMs: Date.parse(modified) };
        }
        const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
        token = truncated ? xmlText(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1]) : undefined;
        // A server answering ListObjects v1 (NextMarker) would end the walk early: a partial backup or GC, silently.
        if (truncated && !token) throw new Error('S3 list: truncated without a NextContinuationToken (the server must support ListObjectsV2)');
      } while (token);
    },
    async delete(sha) {
      assertSha(sha);
      const res = await send('DELETE', urlFor(keyFor(sha)));
      if (!res.ok && res.status !== 404) await fail('delete', res);
    },
    async deleteIfStale(sha, cutoffMs) {
      assertSha(sha);
      const started = Date.now();
      const head = await send('HEAD', urlFor(keyFor(sha)));
      if (head.status === 404) return false;
      if (!head.ok) await fail('head', head);
      const modified = Date.parse(head.headers.get('last-modified') ?? '');
      // Last-Modified has 1 s resolution: treat the whole second as fresh.
      if (!Number.isFinite(modified) || modified + 1000 > cutoffMs) return false;
      if (Date.now() - started > STALE_CHECK_MAX_MS) return false; // slow store: don't widen the race, try next GC
      const res = await send('DELETE', urlFor(keyFor(sha)));
      if (!res.ok && res.status !== 404) await fail('delete', res);
      return true;
    },
    async sweepLeftovers() {
      // Nothing to repair: S3 PUTs are atomic and there are no temp or set-aside objects.
    },
  };
}

const xmlText = (s: string | undefined) => s?.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]);
