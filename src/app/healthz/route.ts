// Liveness: the process answers. No auth, no cookies, no dependencies (see /readyz for those).
export function GET() {
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}
