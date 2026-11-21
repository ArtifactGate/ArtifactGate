import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { count, inSpan, scrubAttributes, startTelemetry } from '@/ops/telemetry';

describe('telemetry scrubbing', () => {
  it('cuts content tokens out of every string and query strings out of URL-like attributes', () => {
    const a: Record<string, unknown> = {
      'url.path': '/t/AbCdEfGhIjKlMnOpQrStUvWx/index.html', 'url.full': 'http://v-1.c.localhost/t/AbCdEfGhIjKlMnOpQrStUvWx/?x=1',
      'http.target': '/auth/callback?code=secret&state=s', 'url.query': 'code=secret', 'mcp.tool': 'publish_artifact', n: 3,
    };
    scrubAttributes(a);
    expect(a).toEqual({
      'url.path': '/t/[redacted]/index.html', 'url.full': 'http://v-1.c.localhost/t/[redacted]/', 'http.target': '/auth/callback',
      'url.query': 'code=secret', 'mcp.tool': 'publish_artifact', n: 3,
    });
  });
});

describe('OTLP export', () => {
  const got: { path: string; body: string }[] = [];
  let server: http.Server;
  let stop: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => { got.push({ path: req.url ?? '', body }); res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
  });
  afterAll(async () => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_EXPORTER_OTLP_PROTOCOL;
    server.close();
  });

  it('is off without OTEL_EXPORTER_OTLP_ENDPOINT, and with it exports scrubbed spans and our counters', async () => {
    const saved = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    expect(await startTelemetry()).toBeNull();
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = saved;

    const t = await startTelemetry();
    stop = t!.shutdown;
    await inSpan('mcp publish_artifact', { 'mcp.tool': 'publish_artifact', 'url.path': '/t/AbCdEfGhIjKlMnOpQrStUvWx/a.html?token=x' }, async () => 1);
    count('mcpCalls', { tool: 'publish_artifact', outcome: 'ok' });
    await stop(); // flushes traces and metrics
    const traces = got.filter((g) => g.path === '/v1/traces').map((g) => g.body).join('\n');
    const metrics = got.filter((g) => g.path === '/v1/metrics').map((g) => g.body).join('\n');
    expect(traces).toContain('mcp publish_artifact');
    expect(traces).toContain('/t/[redacted]/a.html');
    expect(traces).not.toContain('AbCdEfGhIjKlMnOpQrStUvWx');
    expect(traces).not.toContain('token=x');
    expect(metrics).toContain('artifactgate.mcp.calls');
  }, 20_000);
});
