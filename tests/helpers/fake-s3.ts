import crypto from 'node:crypto';
import http from 'node:http';
import { signV4 } from '@/storage/sigv4';

/**
 * Minimal path-style S3 for tests: PUT/GET/HEAD/DELETE objects, ListObjectsV2 with pagination (page size `pageSize`),
 * SigV4 verified by re-signing (wrong secret → 403). `failNext` makes the next N requests answer 503.
 */
export async function fakeS3(opts: { bucket: string; accessKeyId: string; secretAccessKey: string; region?: string; pageSize?: number }) {
  const objects = new Map<string, { body: Buffer; modified: Date }>();
  const state = { failNext: 0, hang: false, listV1: false, requests: [] as string[] };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const tok = (n: number) => Buffer.from(`page+/=${n}`).toString('base64'); // real tokens carry + / =
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url!, `http://${req.headers.host}`);
    state.requests.push(`${req.method} ${url.pathname}${url.search}`);
    if (state.hang) return; // never answers
    if (state.failNext > 0) { state.failNext--; res.writeHead(503).end(); return; }
    const auth = String(req.headers.authorization ?? '');
    const signedNames = /SignedHeaders=([^,]+)/.exec(auth)?.[1].split(';') ?? [];
    const headers = Object.fromEntries(signedNames.filter((n) => !['host', 'x-amz-date', 'x-amz-content-sha256'].includes(n)).map((n) => [n, String(req.headers[n])]));
    const date = String(req.headers['x-amz-date'] ?? '');
    const now = new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`);
    const payloadHash = String(req.headers['x-amz-content-sha256'] ?? '');
    const expect = signV4({ accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey, region: opts.region ?? 'us-east-1', service: 's3' }, { method: req.method!, url, headers, payloadHash, now }).authorization;
    if (auth !== expect || payloadHash !== crypto.createHash('sha256').update(body).digest('hex')) {
      res.writeHead(403, { 'content-type': 'application/xml' }).end('<Error><Code>SignatureDoesNotMatch</Code></Error>');
      return;
    }
    const [, bucket, ...rest] = url.pathname.split('/');
    if (bucket !== opts.bucket) { res.writeHead(404).end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchBucket</Code></Error>'); return; }
    const key = rest.map(decodeURIComponent).join('/');
    if (!key && req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const t = url.searchParams.get('continuation-token');
      const start = t ? Number(/(\d+)$/.exec(Buffer.from(t, 'base64').toString())![1]) : 0;
      const max = Math.min(Number(url.searchParams.get('max-keys') ?? 1000), opts.pageSize ?? 1000);
      const page = keys.slice(start, start + max);
      const more = start + page.length < keys.length;
      res.writeHead(200, { 'content-type': 'application/xml' }).end(`<?xml version="1.0"?><ListBucketResult>${page.map((k) => `<Contents><Key>${esc(k)}</Key><LastModified>${objects.get(k)!.modified.toISOString()}</LastModified></Contents>`).join('')}<IsTruncated>${more}</IsTruncated>${more && !state.listV1 ? `<NextContinuationToken>${esc(tok(start + page.length))}</NextContinuationToken>` : ''}</ListBucketResult>`);
      return;
    }
    const o = objects.get(key);
    if (req.method === 'PUT') { objects.set(key, { body, modified: new Date() }); res.writeHead(200).end(); return; }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204).end(); return; }
    if (!o) { res.writeHead(404).end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchKey</Code></Error>'); return; }
    res.writeHead(200, { 'last-modified': o.modified.toUTCString(), 'content-length': o.body.length });
    res.end(req.method === 'HEAD' ? undefined : o.body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { endpoint, objects, state, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
