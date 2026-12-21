import { effectiveRole } from '@/domain/access';
import type { Ctx } from '@/domain/ctx';
import { checkFilePath, entryPath, pickPath } from '@/domain/paths';
import { fileView, mediaPage } from './file-view';
import { injectAnnotator } from './annotate';
import { contentDisposition } from './disposition';
import { renderMarkdownPage } from './markdown';
import { mermaidAsset } from './vendor';
import { verifyContentToken } from './token';
import { publicContentAllowed, PUBLIC_PRINCIPAL } from '@/domain/public-links';
import { recordView } from '@/domain/views';
import { watermarkCss, watermarkLine, watermarkText, watermarkTile } from '@/web/viewer/watermark';

const NOT_FOUND = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' } });

/**
 * Serves one file of one version on the isolated content host. Every failure (bad token, lost access,
 * deleted artifact, bad or missing path) is the same 404. Never sets or reads cookies.
 */
/** The one file of a `file` artifact version. */
async function fileEntry(ctx: Ctx, versionId: string): Promise<string> {
  return (await ctx.db.selectFrom('version_files').select('path').where('version_id', '=', versionId).executeTakeFirst())?.path ?? '';
}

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
    .select(['v.artifact_id', 'v.number', 'a.kind', 'a.title']).where('v.id', '=', input.versionId).executeTakeFirst();
  if (!v) return NOT_FOUND();
  // Re-checked on every request so revoked access stops working immediately, not when the token expires.
  // A public link's frame (principal `pub:<linkId>`): only while the link is live and only its current version.
  const isPublic = auth.userId.startsWith(PUBLIC_PRINCIPAL);
  const allowed = isPublic
    ? await publicContentAllowed(ctx, auth.userId.slice(PUBLIC_PRINCIPAL.length), input.versionId)
    : !!(await effectiveRole(ctx, { userId: auth.userId }, { type: 'artifact', id: v.artifact_id }));
  if (!allowed) return NOT_FOUND();

  const entry = v.kind === 'file' ? await fileEntry(ctx, input.versionId) : entryPath(v.kind, []);
  let requested: string;
  try {
    requested = checkFilePath(input.path === '' ? entry : input.path.endsWith('/') ? `${input.path}index.html` : input.path, { anyExtension: v.kind === 'file' });
  } catch {
    return NOT_FOUND();
  }
  // Exact path, else the same path in another case/Unicode form (stored paths are folded; links may not be).
  const path = pickPath(await versionPaths(ctx, input.versionId), requested);
  if (!path) return NOT_FOUND();
  const file = await ctx.db.selectFrom('version_files').select(['blob_sha256', 'content_type'])
    .where('version_id', '=', input.versionId).where('path', '=', path).executeTakeFirst();
  if (!file) return NOT_FOUND();
  // A view = the entry served (opening the artifact; a text file artifact opens at its own path). Pages clicked inside
  // it, its data files, and a media page's image/video request don't count.
  const counted = input.path === '' || (v.kind === 'file' && path === entry && fileView(file.content_type) === 'inline');
  // A counted response is revalidated every time (no-cache): an open served from the browser cache would go uncounted.
  const asCounted = (res: Response) => { if (counted) res.headers.set('cache-control', 'private, no-cache'); return res; };
  if (counted) {
    await recordView(ctx, { artifactId: v.artifact_id, version: Number(v.number), viewer: isPublic ? 'public' : { userId: auth.userId } });
  }
  const bytes = await ctx.blobs.get(file.blob_sha256);
  if (!bytes) {
    ctx.log.error({ sha: file.blob_sha256 }, 'blob missing for version file');
    return NOT_FOUND();
  }

  const appOrigin = new URL(ctx.config.appUrl).origin;
  if (v.kind === 'file') {
    const fileResponse = serveSingleFile({ entry: input.path === '', path, contentType: file.content_type, bytes, title: v.title, appOrigin });
    if (fileResponse) return asCounted(fileResponse);
  }

  const isMarkdown = path.toLowerCase().endsWith('.md');
  const isHtml = isMarkdown || file.content_type.startsWith('text/html');
  // Missing bundle → diagrams stay as source text; the page itself still works.
  const mermaidSrc = isMarkdown
    ? await mermaidAsset().then((a) => `${appOrigin}/vendor/mermaid.js?v=${a.hash}`, (err) => { ctx.log.error({ err }, 'mermaid bundle unavailable'); return undefined; })
    : undefined;
  const html = isMarkdown ? new TextEncoder().encode(renderMarkdownPage(new TextDecoder().decode(bytes), v.title, { mermaidSrc })) : bytes;
  // HTML pages get the comment selection bridge (see src/content/annotate.ts); everything else is served as stored.
  // The bridge also needs the version's file list: links to anything else are handed to the viewer (sibling artifacts).
  const files = isHtml ? await versionPaths(ctx, input.versionId) : [];
  const mark = isHtml && !isPublic ? await pageWatermark(ctx, v.artifact_id, auth.userId) : undefined;
  const body = isHtml ? injectAnnotator(html, { appOrigin, file: path, files, mark }) : bytes;
  return asCounted(new Response(body as BodyInit, {
    status: 200,
    headers: {
      'content-type': isHtml ? 'text/html; charset=utf-8' : file.content_type,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'private, max-age=300',
      // CSP sandbox: even when opened top-level (e.g. a content URL opened directly in a tab), content runs with an opaque origin —
      // no cookies, storage or service workers — so it can't toss cookies onto a parent domain shared with the app.
      'content-security-policy': sandboxCsp(appOrigin),
      // Sandboxed pages have an opaque origin ("null"), so their fetch('data.json') of a sibling file is cross-origin.
      // Safe to open: the token in the path is the only credential (no cookies), and anyone holding it can open the file anyway.
      ...(isHtml ? {} : { 'access-control-allow-origin': '*' }),
    },
  }));
}

/**
 * The page's own watermark layer (style for `markScript`) when the artifact's entity watermarks: the token's user and
 * the time the page was served, offset half a tile from the viewer's layer. Never for public links (nobody to name).
 */
async function pageWatermark(ctx: Ctx, artifactId: string, userId: string): Promise<string | undefined> {
  const row = await ctx.db.selectFrom('artifacts as a').innerJoin('entities as e', 'e.id', 'a.entity_id')
    .innerJoin('users as u', (j) => j.on('u.id', '=', userId))
    .select(['e.watermark', 'u.name', 'u.email']).where('a.id', '=', artifactId).executeTakeFirst();
  if (!row || Number(row.watermark) !== 1) return undefined;
  return watermarkCss(watermarkTile(watermarkLine(watermarkText(row), new Date())), { position: 'fixed', offset: true });
}

const sandboxCsp = (appOrigin: string) =>
  `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals; frame-ancestors ${appOrigin}; base-uri 'none'; form-action 'none'`;

/**
 * The single file of a `file` artifact. null = serve it like any site file (HTML, Markdown, SVG: same sandbox).
 * - entry of a media file → a generated page showing it (inside the usual sandbox)
 * - PDF → the one place without CSP `sandbox`: browsers won't render PDFs under it. Safe because the content host is
 *   its own cookie-less origin, the type is fixed by the stored extension + nosniff, and framing stays app-only.
 * - text types → text/plain so the browser shows them instead of downloading
 * - anything else → an attachment (never rendered)
 */
function serveSingleFile(f: { entry: boolean; path: string; contentType: string; bytes: Uint8Array; title: string; appOrigin: string }): Response | null {
  const view = fileView(f.contentType);
  const base = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'private, max-age=300' };
  const name = f.path.slice(f.path.lastIndexOf('/') + 1);
  if (view === 'media' && f.entry) {
    return new Response(mediaPage(f.path, f.contentType, f.title, f.appOrigin), { headers: { ...base, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': sandboxCsp(f.appOrigin) } });
  }
  if (view === 'pdf') {
    return new Response(f.bytes as BodyInit, { headers: { ...base, 'content-type': 'application/pdf', 'content-disposition': contentDisposition(name, 'inline'), 'content-security-policy': `frame-ancestors ${f.appOrigin}` } });
  }
  if (view === 'download') {
    return new Response(f.bytes as BodyInit, { headers: { ...base, 'content-type': f.contentType, 'content-disposition': contentDisposition(name), 'content-security-policy': sandboxCsp(f.appOrigin) } });
  }
  if (view === 'inline' && /^(text\/(plain|csv|yaml)|application\/(json|xml))/.test(f.contentType)) {
    return new Response(f.bytes as BodyInit, { headers: { ...base, 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': sandboxCsp(f.appOrigin) } });
  }
  if (view === 'media') {
    return new Response(f.bytes as BodyInit, { headers: { ...base, 'content-type': f.contentType, 'content-security-policy': sandboxCsp(f.appOrigin) } });
  }
  return null;
}
