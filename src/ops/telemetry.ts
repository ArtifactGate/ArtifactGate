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

/** Runs `fn` in a span; errors are recorded on it (message only) and rethrown. `failed`: a result that is an error. */
export async function inSpan<T>(name: string, attrs: Attributes, fn: () => Promise<T>, failed?: (r: T) => string | null): Promise<T> {
  return tracer.startActiveSpan(name, { attributes: attrs }, async (span) => {
    try {
      const r = await fn();
      const why = failed?.(r);
      if (why) span.setStatus({ code: SpanStatusCode.ERROR, message: why });
      return r;
    } catch (e) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: e instanceof Error ? e.message.slice(0, 200) : 'error' });
      throw e;
    } finally {
      span.end();
    }
  });
}

/**
 * Before anything leaves the process. Secrets travel in URLs here: content tokens (`/t/<token>/`, rewritten to
 * `/content/<version>/<token>/`), reset / verify / invite tokens in paths, OIDC and OAuth codes in query strings.
 * - every string (attributes, span names, status messages): token path segments → `[redacted]`
 * - URL-like attributes lose their query string; `*query*` attributes are replaced whole (they hold it without `?`)
 * - who sent it stays home: client address, peer address/port, user agent are dropped
 */
const TOKEN_SEGMENT = /\/(t|reset|verify|invite|pub|content\/[^/?#\s]+)\/[A-Za-z0-9_.~-]{8,}(?=[/?#\s"]|$)/g;
const DROP = new Set(['client.address', 'client.port', 'network.peer.address', 'network.peer.port', 'user_agent.original', 'http.user_agent', 'http.client_ip', 'net.peer.ip', 'net.peer.port']);
export const scrubText = (s: string) => s.replace(TOKEN_SEGMENT, (_, p: string) => `/${p}/[redacted]`);
export function scrubAttributes(attrs: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(attrs)) {
    if (DROP.has(k)) { delete attrs[k]; continue; }
    if (typeof v !== 'string') continue;
    if (/query/i.test(k)) { attrs[k] = '[redacted]'; continue; }
    let s = scrubText(v);
    if (/url|target|path|route/i.test(k)) s = s.replace(/\?[^]*$/, '');
    attrs[k] = s;
  }
}
