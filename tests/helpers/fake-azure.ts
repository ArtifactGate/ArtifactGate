import http from 'node:http';
import { sharedKey } from '@/storage/azure-blob-store';

/**
 * Minimal Azure Blob service for tests (path-style like Azurite: /<account>/<container>/<blob>): put/get/head/delete
 * blobs, list with paging (`pageSize`), conditional delete (If-Unmodified-Since → 412), Shared Key checked by
 * re-signing (wrong key → 403). The real-service check is the Azurite test in tests/storage/azure-storage.test.ts.
 */
export async function fakeAzure(opts: { account: string; key: string; container: string; pageSize?: number }) {
  const blobs = new Map<string, { body: Buffer; modified: Date }>();
  const state = { failNext: 0, requests: [] as string[] };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url!, `http://${req.headers.host}`);
    state.requests.push(`${req.method} ${url.pathname}${url.search}`);
    if (state.failNext > 0) { state.failNext--; res.writeHead(503).end(); return; }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k !== 'authorization' && k !== 'host' && k !== 'connection')
      .map(([k, v]) => [k, String(v)]));
    if (req.headers.authorization !== sharedKey(opts.account, opts.key, { method: req.method!, url, headers })) {
      res.writeHead(403, { 'x-ms-error-code': 'AuthenticationFailed' }).end(); return;
    }
    const [, account, container, ...rest] = url.pathname.split('/');
    if (account !== opts.account || container !== opts.container) {
      res.writeHead(404, { 'x-ms-error-code': 'ContainerNotFound' }).end(); return;
    }
    const name = rest.map(decodeURIComponent).join('/');
    if (!name && url.searchParams.get('comp') === 'list') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const names = [...blobs.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = Number(url.searchParams.get('marker') || 0);
      const max = Math.min(Number(url.searchParams.get('maxresults') ?? 5000), opts.pageSize ?? 5000);
      const page = names.slice(start, start + max);
      const next = start + page.length < names.length ? String(start + page.length) : '';
      res.writeHead(200, { 'content-type': 'application/xml' }).end(`<?xml version="1.0"?><EnumerationResults><Blobs>${page.map((k) =>
        `<Blob><Name>${esc(k)}</Name><Properties><Last-Modified>${blobs.get(k)!.modified.toUTCString()}</Last-Modified></Properties></Blob>`).join('')}</Blobs><NextMarker>${next}</NextMarker></EnumerationResults>`);
      return;
    }
    const b = blobs.get(name);
    if (req.method === 'PUT') {
      if (req.headers['x-ms-blob-type'] !== 'BlockBlob') { res.writeHead(400).end(); return; }
      blobs.set(name, { body, modified: new Date() }); res.writeHead(201).end(); return;
    }
    if (!b) { res.writeHead(404, { 'x-ms-error-code': 'BlobNotFound' }).end(); return; }
    if (req.method === 'DELETE') {
      const since = req.headers['if-unmodified-since'];
      // Second resolution, like the real service.
      if (since && Math.floor(b.modified.getTime() / 1000) * 1000 > Date.parse(String(since))) { res.writeHead(412, { 'x-ms-error-code': 'ConditionNotMet' }).end(); return; }
      blobs.delete(name); res.writeHead(202).end(); return;
    }
    res.writeHead(200, { 'last-modified': b.modified.toUTCString(), 'content-length': b.body.length });
    res.end(req.method === 'HEAD' ? undefined : b.body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/${opts.account}`;
  return { endpoint, blobs, state, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
