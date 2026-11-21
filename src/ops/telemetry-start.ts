import { scrubAttributes, scrubText } from './telemetry';

/**
 * Starts the OpenTelemetry SDK (only from src/instrumentation.ts, so route code never bundles it). Off unless
 * OTEL_EXPORTER_OTLP_ENDPOINT is set. Every span passes `scrubAttributes` / `scrubText` on its way out.
 */
const STARTED = Symbol.for('artifactgate.otel');
export async function startTelemetry(): Promise<{ shutdown: () => Promise<void> } | null> {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return null;
  const g = globalThis as { [STARTED]?: { shutdown: () => Promise<void> } };
  if (g[STARTED]) return g[STARTED]; // dev: register() can run again; one SDK, one set of patches
  const [{ NodeSDK }, { OTLPTraceExporter }, { OTLPMetricExporter }, { PeriodicExportingMetricReader }, { envDetector, resourceFromAttributes }, { HttpInstrumentation }, { PgInstrumentation }] = await Promise.all([
    import('@opentelemetry/sdk-node'), import('@opentelemetry/exporter-trace-otlp-http'), import('@opentelemetry/exporter-metrics-otlp-http'),
    import('@opentelemetry/sdk-metrics'), import('@opentelemetry/resources'), import('@opentelemetry/instrumentation-http'), import('@opentelemetry/instrumentation-pg'),
  ]);
  const otlp = new OTLPTraceExporter();
  const traceExporter = {
    export(spans: Parameters<typeof otlp.export>[0], done: Parameters<typeof otlp.export>[1]) {
      for (const s of spans) {
        scrubAttributes(s.attributes as Record<string, unknown>);
        for (const ev of s.events) if (ev.attributes) scrubAttributes(ev.attributes as Record<string, unknown>);
        for (const l of s.links) if (l.attributes) scrubAttributes(l.attributes as Record<string, unknown>);
        const w = s as unknown as { name: string; status: { message?: string } };
        w.name = scrubText(w.name).replace(/\?\S*/, ''); // e.g. Next's "fetch GET https://…?pageToken=…"
        if (w.status?.message) w.status = { ...w.status, message: scrubText(w.status.message) };
      }
      return otlp.export(spans, done);
    },
    shutdown: () => otlp.shutdown(),
    forceFlush: () => otlp.forceFlush(),
  };
  const sdk = new NodeSDK({
    // Only OTEL_RESOURCE_ATTRIBUTES / OTEL_SERVICE_NAME: no host names, process owner or command line.
    resourceDetectors: [envDetector],
    resource: resourceFromAttributes({ 'service.name': process.env.OTEL_SERVICE_NAME || 'artifactgate' }),
    traceExporter,
    metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: Number(process.env.OTEL_METRIC_EXPORT_INTERVAL) || 60_000 })],
    instrumentations: [
      new HttpInstrumentation({ ignoreIncomingRequestHook: (req) => /^\/(healthz|readyz)\b/.test(req.url ?? '') }), // probes would drown the rest
      new PgInstrumentation({ enhancedDatabaseReporting: false }), // statements yes, parameter values no
    ],
  });
  sdk.start();
  const handle = { shutdown: () => sdk.shutdown() };
  g[STARTED] = handle; // flushed on SIGTERM by src/instrumentation.ts
  return handle;
}
