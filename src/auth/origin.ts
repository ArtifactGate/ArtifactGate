/**
 * Same-origin check for state-changing route handlers (they don't get the server-action Origin check).
 * Browsers send Origin on every cross-site POST; a missing header is refused too.
 */
export const isSameOrigin = (headers: Headers, appUrl: string): boolean => headers.get('origin') === new URL(appUrl).origin;
