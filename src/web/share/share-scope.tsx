import Link from 'next/link';
import type { ShareScope, ShareTarget } from './share-data';

/** What a share on this target covers, and the nearest place above it whose members also have access. */
export function ShareScopeNote({ type, scope, share }: { type: ShareTarget['type']; scope: ShareScope; share?: boolean }) {
  const what = type === 'project' ? 'Access applies to every folder and artifact in this project.'
    : type === 'folder' ? 'Access applies to everything in this folder.'
      : 'Access to this artifact only.';
  if (!scope) return <>{what}</>;
  return <>{what} People with access to <Link className="underline" href={share ? `${scope.path}/share` : scope.path}>{scope.name}</Link> also have access.</>;
}
