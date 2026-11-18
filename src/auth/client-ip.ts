/**
 * Client IP from the one header our own reverse proxy sets (auth-hardening §2). Never from a header the client
 * controls: with nothing configured this returns null. For x-forwarded-for, the last hop is the one our proxy appended.
 */
export function clientIp(headers: Headers, trustedHeader: string | undefined): string | null {
  if (!trustedHeader) return null;
  const v = headers.get(trustedHeader);
  if (!v) return null;
  const ip = trustedHeader === 'x-forwarded-for' ? v.split(',').at(-1) : v;
  return ip?.trim() || null;
}
