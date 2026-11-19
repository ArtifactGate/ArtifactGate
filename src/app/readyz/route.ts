import { connection } from 'next/server';
import { readiness } from '@/ops/health';
import { getCtx } from '@/runtime';

// Readiness: database + storage. 503 (with which check failed) until both work; invalid config also means not ready.
export async function GET() {
  await connection(); // request time only: never prerendered at build (needs runtime config)
  const r = await getCtx().then(readiness, () => ({ ok: false, checks: { config: false } }));
  return Response.json(r, { status: r.ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}
