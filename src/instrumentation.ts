// Server startup hook (Next instrumentation). Schedules daily garbage collection in the Node runtime.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
  const { getCtx } = await import('./runtime');
  const { runGc } = await import('./jobs/gc');
  const DAY = 24 * 3600_000;
  // ponytail: in-process timer, single replica; needs a leader lock (or an external cron calling `pnpm admin gc`) when scaled out.
  const gc = async () => {
    try {
      const ctx = await getCtx();
      const r = await runGc(ctx);
      ctx.log.info(r, 'gc finished');
    } catch (err) {
      console.error('gc failed', err);
    }
  };
  setTimeout(gc, 5 * 60_000).unref(); // also shortly after boot, so frequently redeployed servers still collect
  setInterval(gc, DAY).unref();

  // Google group sync. ponytail: same single-replica in-process timer as gc; leader lock if scaled out.
  const ctx = await getCtx().catch(() => null);
  if (ctx?.config.google) {
    const { runGroupSync } = await import('./jobs/group-sync');
    let running = false;
    const sync = async () => {
      if (running) return; // a slow run never overlaps the next tick
      running = true;
      try {
        ctx.log.info(await runGroupSync(ctx), 'group sync finished');
      } catch (err) {
        ctx.log.error({ err: String(err) }, 'group sync crashed');
      } finally {
        running = false;
      }
    };
    setTimeout(sync, 60_000).unref();
    setInterval(sync, ctx.config.groupSyncIntervalMin * 60_000).unref();
  }
}
