import { metrics, SpanStatusCode, trace, type Attributes } from '@opentelemetry/api';

/**
 * OpenTelemetry, off unless OTEL_EXPORTER_OTLP_ENDPOINT is set (standard OTEL_* variables: endpoint, headers,
 * service name). Traces + metrics over OTLP/HTTP to any collector (Grafana/Tempo, Jaeger, SigNoz, Honeycomb, …).
 * Without a started SDK every call below is a no-op of @opentelemetry/api: cheap to leave in the code paths.
 */
const tracer = trace.getTracer('artifactgate'); // tracers proxy to the provider registered later; meters don't:
const COUNTERS = {
  mcpCalls: ['artifactgate.mcp.calls', 'MCP tool calls, by tool and outcome'],
  versions: ['artifactgate.versions.created', 'Artifact versions written (publish, update, restore)'],
  rateLimited: ['artifactgate.rate_limit.refused', 'Requests refused by a rate limit, by limit'],
  authFailures: ['artifactgate.auth.failures', 'Failed sign-in steps, by kind'],
} as const;
type CounterName = keyof typeof COUNTERS;
// A meter taken before the SDK starts stays a no-op forever, so counters are (re)made for the current provider.
let made: { provider: unknown; counters: Record<CounterName, ReturnType<ReturnType<typeof metrics.getMeter>['createCounter']>> } | null = null;
export function count(name: CounterName, attrs: Attributes = {}): void {
  const provider = metrics.getMeterProvider();
  if (made?.provider !== provider) {
    const meter = provider.getMeter('artifactgate');
    made = { provider, counters: Object.fromEntries(Object.entries(COUNTERS).map(([k, [n, description]]) => [k, meter.createCounter(n, { description })])) as never };
  }
  made.counters[name].add(1, attrs);
}

/** Runs `fn` in a span; errors are recorded on it (message only) and rethrown. */
export async function inSpan<T>(name: string, attrs: Attributes, fn: () => Promise<T>): Promise<T> {
  return tracer.startActiveSpan(name, { attributes: attrs }, async (span) => {
    try {
      return await fn();
    } catch (e) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: e instanceof Error ? e.message.slice(0, 200) : 'error' });
      throw e;
    } finally {
      span.end();
    }
  });
}

/**
 * Before anything leaves the process: content URLs carry access tokens (`/t/<token>/`) and callbacks carry codes in
 * query strings. Every string attribute gets the token cut out; URL-like ones lose their query string.
 */
const TOKEN_PATH = /\/t\/[A-Za-z0-9_-]{16,}(?=\/|$)/g;
export function scrubAttributes(attrs: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v !== 'string') continue;
    let s = v.replace(TOKEN_PATH, '/t/[redacted]');
    if (/url|target|query|path|route/i.test(k)) s = s.replace(/\?[^]*$/, k.includes('query') ? '[redacted]' : '');
    attrs[k] = s;
  }
}

/** Started from src/instrumentation.ts (Node runtime only). null when not configured; else a flush-and-stop handle. */
export async function startTelemetry(): Promise<{ shutdown: () => Promise<void> } | null> {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return null;
  const [{ NodeSDK }, { OTLPTraceExporter }, { OTLPMetricExporter }, { PeriodicExportingMetricReader }, { resourceFromAttributes }, { HttpInstrumentation }, { PgInstrumentation }] = await Promise.all([
    import('@opentelemetry/sdk-node'), import('@opentelemetry/exporter-trace-otlp-http'), import('@opentelemetry/exporter-metrics-otlp-http'),
    import('@opentelemetry/sdk-metrics'), import('@opentelemetry/resources'), import('@opentelemetry/instrumentation-http'), import('@opentelemetry/instrumentation-pg'),
  ]);
  const otlp = new OTLPTraceExporter();
  // Scrub on the way out (the SDK hands finished spans to the exporter; their attribute objects are plain).
  const traceExporter: typeof otlp = Object.assign(Object.create(otlp), {
    export: (spans: Parameters<typeof otlp.export>[0], done: Parameters<typeof otlp.export>[1]) => {
      for (const s of spans) {
        scrubAttributes(s.attributes as Record<string, unknown>);
        for (const ev of s.events) if (ev.attributes) scrubAttributes(ev.attributes as Record<string, unknown>);
      }
      return otlp.export(spans, done);
    },
  });
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({ 'service.name': process.env.OTEL_SERVICE_NAME || 'artifactgate' }),
    traceExporter,
    metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: 60_000 })],
    instrumentations: [
      // Probes would drown everything else.
      new HttpInstrumentation({ ignoreIncomingRequestHook: (req) => /^\/(healthz|readyz)\b/.test(req.url ?? '') }),
      new PgInstrumentation({ enhancedDatabaseReporting: false }), // statements yes, parameter values no
    ],
  });
  sdk.start();
  process.once('SIGTERM', () => { void sdk.shutdown(); });
  return { shutdown: () => sdk.shutdown() };
}
