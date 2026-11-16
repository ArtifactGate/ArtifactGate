import type { Config } from '@/config';

export type HostKind = { kind: 'app' } | { kind: 'content'; versionId: string } | { kind: 'unknown' };

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Which origin a request's Host header addresses. Port ignored, case-insensitive. */
export function classifyHost(config: Pick<Config, 'appUrl' | 'contentDomain'>, host: string): HostKind {
  const h = host.toLowerCase().replace(/:\d+$/, '');
  if (!h) return { kind: 'unknown' };
  if (h === new URL(config.appUrl).hostname.toLowerCase()) return { kind: 'app' };
  const m = new RegExp(`^v-(${UUID})\\.${config.contentDomain.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).exec(h);
  return m ? { kind: 'content', versionId: m[1] } : { kind: 'unknown' };
}
