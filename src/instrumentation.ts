// Server startup hook (Next instrumentation). Schedules daily garbage collection in the Node runtime.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
  // The image sets NEXT_MANUAL_SIG_HANDLE=true: Next leaves SIGTERM/SIGINT to us, so telemetry can flush before the
  // exit (Next's own handler exits too early). Installed first and always: as PID 1 an unhandled SIGTERM is ignored.
  let otel: { shutdown: () => Promise<void> } | null = null;
  if (process.env.NEXT_MANUAL_SIG_HANDLE === 'true') {
    for (const sig of ['SIGTERM', 'SIGINT'] as const) {
      process.once(sig, () => {
        void Promise.race([otel?.shutdown(), new Promise((r) => setTimeout(r, 5000))]).finally(() => process.exit(0));
      });
    }
  }
  // Before anything else, so Next's own spans (routes, rendering) and the HTTP/Postgres instrumentation attach to it.
  const { startTelemetry } = await import('./ops/telemetry-start');
  otel = await startTelemetry();
  if (otel) console.info('OpenTelemetry export on:', process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
  const { getCtx } = await import('./runtime');
  const { runGc } = await import('./jobs/gc');
  const { runOnce } = await import('./ops/jobs');
  const DAY = 24 * 3600_000;
  // Every replica ticks; the job_runs lease lets one of them collect per day (src/ops/jobs.ts).
  const gc = async () => {
    try {
      const ctx = await getCtx();
      await runOnce(ctx, 'gc', { everyMs: DAY, leaseMs: 6 * 3600_000 }, async () => ctx.log.info(await runGc(ctx), 'gc finished'));
    } catch (err) {
      console.error('gc failed', err);
    }
  };
  setTimeout(gc, 5 * 60_000).unref(); // shortly after boot too: a server redeployed more often than daily still collects
  setInterval(gc, 10 * 60_000).unref();

  // Docs seeding and group sync need a working context. If the database isn't reachable at boot, keep trying with
  // a growing delay (30 s → 10 min) instead of silently never starting them. Invalid config can't fix itself: no retry.
  const { ConfigError } = await import('./config');
  let delay = 30_000;
  const tryStart = (): Promise<void> => getCtx().then(
    (ctx) => startJobs(ctx).catch((err) => ctx.log.error({ err: String(err) }, 'startup jobs failed')),
    (err) => {
      if (err instanceof ConfigError) return console.error('startup jobs not started: invalid configuration:', err.message);
      console.error(`startup jobs waiting for the database (retry in ${delay / 1000}s):`, String(err));
      setTimeout(tryStart, delay).unref();
      delay = Math.min(delay * 2, 10 * 60_000);
    },
  );
  await tryStart();
}

async function startJobs(ctx: Awaited<ReturnType<typeof import('./runtime').getCtx>>) {
  // Fetch SSO provider metadata now, not on the first sign-in click. Not awaited; never fails startup.
  const { warmDiscovery } = await import('./auth/oidc');
  void warmDiscovery(ctx);

  // Built-in User/Admin guides: first start creates them, later starts publish a new version when docs/ changed.
  const { seedBuiltinDocs } = await import('./jobs/builtin-docs');
  const { runOnce } = await import('./ops/jobs');
  // One replica at a time (a deploy starts several at once); each checks for changed docs/ when it gets the lease.
  runOnce(ctx, 'builtin-docs', { everyMs: 0, leaseMs: 10 * 60_000 }, async () => ctx.log.info(await seedBuiltinDocs(ctx), 'built-in docs checked'))
    .catch((err) => ctx.log.error({ err: String(err) }, 'built-in docs failed'));

  // Google group sync: every replica ticks each minute; one runs it per GROUP_SYNC_INTERVAL, never two at once.
  if (ctx.config.google) {
    const { runGroupSync } = await import('./jobs/group-sync');
    const every = ctx.config.groupSyncIntervalMin * 60_000;
    const sync = () => runOnce(ctx, 'group-sync', { everyMs: every, leaseMs: Math.max(every, 3600_000) }, async () => {
      ctx.log.info(await runGroupSync(ctx), 'group sync finished');
    }).catch((err) => ctx.log.error({ err: String(err) }, 'group sync crashed'));
    setTimeout(sync, 60_000).unref();
    setInterval(sync, 60_000).unref();
  }
}
