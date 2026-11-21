import crypto from 'node:crypto';
import { assertSha, type BlobStore } from './blob-store';
import { EMPTY_SHA256, sha256Hex, signV4, uriEncode } from './sigv4';

export type S3Config = {
  driver: 's3'; endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string;
  prefix: string; pathStyle: boolean;
};

const MAX_ATTEMPTS = 3;

/**
 * S3-compatible blob store (AWS S3, MinIO, Garage, Ceph RGW, R2, …) over plain `fetch` + SigV4: no SDK.
 * Objects live at `<prefix><sha[0:2]>/<sha>`. S3 has no atomic rename, so the local store's move-aside dance has
 * no equivalent: `put` always writes the whole object (refreshing LastModified, which is what GC's grace looks at)
 * and `deleteIfStale` is HEAD (fresh → keep) then DELETE.
 * ponytail: a put of the same bytes landing between that HEAD and DELETE (milliseconds, for content unreferenced for
 * 30+ days and an hour old) loses the object; S3 conditional deletes on LastModified would close it where supported.
 */
export function createS3BlobStore(cfg: S3Config, doFetch: typeof fetch = fetch): BlobStore {
  const endpoint = new URL(cfg.endpoint);
  const creds = { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region, service: 's3' };
  const base = cfg.pathStyle
    ? `${endpoint.origin}${endpoint.pathname.replace(/\/+$/, '')}/${uriEncode(cfg.bucket)}`
    : `${endpoint.protocol}//${cfg.bucket}.${endpoint.host}${endpoint.pathname.replace(/\/+$/, '')}`;
  const keyFor = (sha: string) => `${cfg.prefix}${sha.slice(0, 2)}/${sha}`;
  const urlFor = (key: string, query?: Record<string, string>) => {
    const u = new URL(`${base}/${key.split('/').map(uriEncode).join('/')}`);
    for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, v);
    return u;
  };

  async function send(method: string, url: URL, body?: Uint8Array, headers: Record<string, string> = {}): Promise<Response> {
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256;
    let last: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await doFetch(url, {
          method, redirect: 'error', body: body as BodyInit | undefined,
          headers: signV4(creds, { method, url, payloadHash, headers: { ...headers, ...(body ? { 'content-length': String(body.length) } : {}) } }),
        });
        if (res.status < 500 && res.status !== 429) return res;
        last = new Error(`S3 ${method} ${url.pathname}: HTTP ${res.status}`);
        await res.arrayBuffer().catch(() => {});
      } catch (e) {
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
      const res = await send('PUT', urlFor(keyFor(sha)), bytes, { 'content-type': 'application/octet-stream' });
      if (!res.ok) await fail('put', res);
      await res.arrayBuffer().catch(() => {});
      return sha;
    },
    async get(sha) {
      assertSha(sha);
      const res = await send('GET', urlFor(keyFor(sha)));
      if (res.status === 404) return null;
      if (!res.ok) await fail('get', res);
      return new Uint8Array(await res.arrayBuffer());
    },
    async has(sha) {
      assertSha(sha);
      const res = await send('HEAD', urlFor(keyFor(sha)));
      if (res.status === 404) return false;
      if (!res.ok) await fail('head', res); // 403 etc. is an error, not "missing": the readiness check relies on it
      return true;
    },
    async *list() {
      let token: string | undefined;
      do {
        const res = await send('GET', new URL(`${base}/?${new URLSearchParams({ 'list-type': '2', prefix: cfg.prefix, ...(token ? { 'continuation-token': token } : {}) })}`));
        if (!res.ok) await fail('list', res);
        const xml = await res.text();
        for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = /<Key>([^<]*)<\/Key>/.exec(m[1])?.[1];
          const modified = /<LastModified>([^<]*)<\/LastModified>/.exec(m[1])?.[1];
          const name = key?.slice(cfg.prefix.length);
          const sha = name && /^[0-9a-f]{2}\/([0-9a-f]{64})$/.exec(name)?.[1];
          if (sha && name!.startsWith(sha.slice(0, 2)) && modified) yield { sha, mtimeMs: Date.parse(modified) };
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1]) : undefined;
      } while (token);
    },
    async delete(sha) {
      assertSha(sha);
      const res = await send('DELETE', urlFor(keyFor(sha)));
      if (!res.ok && res.status !== 404) await fail('delete', res);
    },
    async deleteIfStale(sha, cutoffMs) {
      assertSha(sha);
      const head = await send('HEAD', urlFor(keyFor(sha)));
      if (head.status === 404) return false;
      if (!head.ok) await fail('head', head);
      const modified = Date.parse(head.headers.get('last-modified') ?? '');
      // Last-Modified has 1 s resolution: treat the whole second as fresh.
      if (!Number.isFinite(modified) || modified + 1000 > cutoffMs) return false;
      const res = await send('DELETE', urlFor(keyFor(sha)));
      if (!res.ok && res.status !== 404) await fail('delete', res);
      return true;
    },
    async sweepLeftovers() {
      // Nothing to repair: S3 PUTs are atomic and there are no temp or set-aside objects.
    },
  };
}

const xmlText = (s: string | undefined) => s?.replace(/&(lt|gt|amp|quot|apos);/g, (_, e: string) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[e]!);
