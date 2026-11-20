import { effectiveRole } from '@/domain/access';
import type { Ctx } from '@/domain/ctx';
import { normalizeFilePath } from '@/domain/paths';
import { injectAnnotator } from './annotate';
import { renderMarkdownPage } from './markdown';
import { mermaidAsset } from './vendor';
import { verifyContentToken } from './token';

const NOT_FOUND = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' } });

/**
 * Serves one file of one version on the isolated content host. Every failure (bad token, lost access,
 * deleted artifact, bad or missing path) is the same 404. Never sets or reads cookies.
 */
// Versions are immutable, so their file lists can be kept: a multi-page site no longer re-reads the list per page.
const pathCache = new Map<string, string[]>();
const PATH_CACHE_MAX = 500;
async function versionPaths(ctx: Ctx, versionId: string): Promise<string[]> {
  const hit = pathCache.get(versionId);
  if (hit) return hit;
  const paths = (await ctx.db.selectFrom('version_files').select('path').where('version_id', '=', versionId).execute()).map((f) => f.path).sort();
  if (pathCache.size >= PATH_CACHE_MAX) pathCache.delete(pathCache.keys().next().value!); // oldest first
  pathCache.set(versionId, paths);
  return paths;
}

/** File path from the catch-all route params. They drop a trailing slash; keep it so a folder URL ("about/") serves its index.html. */
export function contentPathFromRoute(segments: string[] | undefined, url: string): string {
  // Route params arrive decoded: a "%2F" inside one segment must stay part of that name, not become a folder separator.
  const path = (segments ?? []).map((p) => p.replaceAll('/', '%2F')).join('/');
  return path && new URL(url).pathname.endsWith('/') ? `${path}/` : path;
}

export async function serveContentFile(ctx: Ctx, input: { versionId: string; token: string; path: string }): Promise<Response> {
  const auth = verifyContentToken(ctx.config.appSecret, input.token, { versionId: input.versionId });
  if (!auth) return NOT_FOUND();

  const v = await ctx.db.selectFrom('versions as v').innerJoin('artifacts as a', 'a.id', 'v.artifact_id')
    .select(['v.artifact_id', 'a.kind', 'a.title']).where('v.id', '=', input.versionId).executeTakeFirst();
  if (!v) return NOT_FOUND();
  // Re-checked on every request so revoked access stops working immediately, not when the token expires.
  if (!(await effectiveRole(ctx, { userId: auth.userId }, { type: 'artifact', id: v.artifact_id }))) return NOT_FOUND();

  const entry = v.kind === 'markdown' ? 'index.md' : 'index.html';
  let path: string;
  try {
    path = normalizeFilePath(input.path === '' ? entry : input.path.endsWith('/') ? `${input.path}index.html` : input.path);
  } catch {
    return NOT_FOUND();
  }
  const file = await ctx.db.selectFrom('version_files').select(['blob_sha256', 'content_type'])
    .where('version_id', '=', input.versionId).where('path', '=', path).executeTakeFirst();
  if (!file) return NOT_FOUND();
  const bytes = await ctx.blobs.get(file.blob_sha256);
  if (!bytes) {
    ctx.log.error({ sha: file.blob_sha256 }, 'blob missing for version file');
    return NOT_FOUND();
  }

  const isMarkdown = path.toLowerCase().endsWith('.md');
  const isHtml = isMarkdown || file.content_type.startsWith('text/html');
  const appOrigin = new URL(ctx.config.appUrl).origin;
  // Missing bundle → diagrams stay as source text; the page itself still works.
  const mermaidSrc = isMarkdown
    ? await mermaidAsset().then((a) => `${appOrigin}/vendor/mermaid.js?v=${a.hash}`, (err) => { ctx.log.error({ err }, 'mermaid bundle unavailable'); return undefined; })
    : undefined;
  const html = isMarkdown ? new TextEncoder().encode(renderMarkdownPage(new TextDecoder().decode(bytes), v.title, { mermaidSrc })) : bytes;
  // HTML pages get the comment selection bridge (see src/content/annotate.ts); everything else is served as stored.
  // The bridge also needs the version's file list: links to anything else are handed to the viewer (sibling artifacts).
  const files = isHtml ? await versionPaths(ctx, input.versionId) : [];
  const body = isHtml ? injectAnnotator(html, { appOrigin, file: path, files }) : bytes;
  return new Response(body as BodyInit, {
    status: 200,
    headers: {
      'content-type': isHtml ? 'text/html; charset=utf-8' : file.content_type,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'private, max-age=300',
      // CSP sandbox: even when opened top-level (e.g. a content URL opened directly in a tab), content runs with an opaque origin —
      // no cookies, storage or service workers — so it can't toss cookies onto a parent domain shared with the app.
      'content-security-policy': `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals; frame-ancestors ${new URL(ctx.config.appUrl).origin}; base-uri 'none'; form-action 'none'`,
    },
  });
}
