import type { ExportedJWKSCache } from 'openid-client';

/**
 * Provider signing keys per issuer, per process. Each login builds a fresh openid-client Configuration, which would
 * otherwise refetch the JWKS every time; openid-client still refetches on an unknown `kid` (rotation). Editing or
 * disabling a provider drops its entry, so an admin can force a pulled key out of use at once.
 */
export const jwksByIssuer = new Map<string, ExportedJWKSCache>();
export const forgetProviderKeys = (issuer: string) => void jwksByIssuer.delete(issuer);
