import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import { notFound } from 'next/navigation';
import { clientIp } from '@/auth/client-ip';
import { fileView } from '@/content/file-view';
import { contentUrl, mintContentToken } from '@/content/token';
import { PUBLIC_PRINCIPAL, publicLinkTarget } from '@/domain/public-links';
import { limitsFor } from '@/ops/rate-limit';
import { getCtx } from '@/runtime';
import { KindBadge } from '@/web/kind-icon';

// The title stays generic: a link preview (chat apps fetch it) must not need the artifact's name to be public too.
export const metadata: Metadata = { title: 'Shared artifact', robots: { index: false, follow: false }, referrer: 'no-referrer' };

/**
 * A public read-only link (src/domain/public-links.ts): no sign-in; the artifact's title and its latest version in
 * the same sandboxed frame the viewer uses. The frame's content token belongs to the link (`pub:<linkId>`), so the
 * content host re-checks the link on every file. Anything wrong (bad/removed link, public links off, deleted) = 404.
 */
export default async function PublicArtifactPage({ params }: PageProps<'/pub/[token]'>) {
  await connection(); // per request, never prerendered: it mints a content token and reads the clock
  const { token } = await params;
  const ctx = await getCtx();
  const ip = clientIp(await headers(), ctx.config.clientIpHeader);
  if (ip && !(await limitsFor(ctx).publicViewPerIp.hit(ip)).ok) notFound();
  const t = await publicLinkTarget(ctx, token);
  if (!t) notFound();
  const contentToken = mintContentToken(ctx.config.appSecret, { versionId: t.versionId, userId: `${PUBLIC_PRINCIPAL}${t.linkId}` });
  // A file artifact shows like in the viewer: PDF in the one unsandboxed frame, text at its own path, others as a download.
  const file = t.kind === 'file'
    ? await ctx.db.selectFrom('version_files').select(['path', 'content_type']).where('version_id', '=', t.versionId).executeTakeFirst()
    : undefined;
  const view = file ? fileView(file.content_type) : null;
  const src = contentUrl(ctx.config, { versionId: t.versionId, token: contentToken, path: file && view === 'inline' ? file.path : '' });
  return (
    <main className="flex h-[calc(100dvh-3.5rem)] flex-col">
      <div className="border-b bg-background">
        <div className="mx-auto flex max-w-5xl items-center gap-2 px-4 py-2">
          <h1 className="flex min-w-0 items-center gap-2 text-sm font-semibold tracking-tight">
            <span className="truncate">{t.title}</span>
            <KindBadge kind={t.kind} />
          </h1>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground"><span className="max-sm:hidden">Shared with a public link · </span>read only</span>
        </div>
      </div>
      {view === 'download' ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <a href={src} className="rounded-md border bg-background px-4 py-2 text-sm font-medium shadow-sm hover:bg-accent" rel="noreferrer">
            Download {file!.path.slice(file!.path.lastIndexOf('/') + 1)}
          </a>
        </div>
      ) : view === 'pdf' ? (
        <iframe className="min-h-0 flex-1 border-0 bg-white" title={t.title} src={src} referrerPolicy="no-referrer" />
      ) : (
        <iframe
          className={`min-h-0 flex-1 border-0 ${view === 'media' ? 'bg-zinc-900' : 'bg-white'}`}
          title={t.title}
          src={src}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals"
          referrerPolicy="no-referrer"
        />
      )}
    </main>
  );
}
