import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getArtifact, listArtifacts, listVersions, publishArtifact, readArtifactFile, restoreVersion, updateArtifact, validateArtifactInput, type FileInput } from '@/domain/artifacts';
import type { Actor, Ctx } from '@/domain/ctx';
import { listEntities, resolveEntity } from '@/domain/entities';
import { addComment, listThreads, replyComment, setResolved } from '@/domain/comments';
import { assertCanUseTags, matchesTags, setTags, tagsFor } from '@/domain/tags';
import { DomainError, InvalidInput } from '@/domain/errors';
import { artifactPath, artifactPathById } from '@/domain/locate';
import { isTextPath } from '@/domain/paths';
import { listProjects, resolveProject } from '@/domain/projects';
import { limitsFor } from '@/ops/rate-limit';
import { omniSearch } from '@/domain/search';

const fileSchema = z.object({
  path: z.string().describe('Relative path, e.g. index.html or assets/app.css'),
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});
const body = {
  content: z.string().optional().describe('Single-file artifact body (becomes index.html or index.md)'),
  files: z.array(fileSchema).optional().describe('Multi-file artifact; must include index.html (html) or index.md (markdown)'),
  message: z.string().optional().describe('Version note'),
};

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };
const ok = (data: unknown): Result => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });

function toFiles(kind: 'html' | 'markdown', a: { content?: string; files?: FileInput[] }): FileInput[] {
  if ((a.content === undefined) === (a.files === undefined)) throw new InvalidInput('give exactly one of content or files');
  return a.content !== undefined ? [{ path: kind === 'html' ? 'index.html' : 'index.md', content: a.content, encoding: 'utf8' }] : a.files!;
}

/** One MCP server per request/actor; tools are thin wrappers over src/domain. */
export function buildMcpServer(ctx: Ctx, actor: Actor): McpServer {
  const server = new McpServer({ name: 'artifactgate', version: '0.1.0' });

  // Tool args are validated by each inputSchema (zod) inside the SDK before reaching here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const run = (fn: (args: any) => Promise<unknown>) => async (args: any): Promise<Result> => {
    try {
      return ok(await fn(args));
    } catch (e) {
      if (e instanceof DomainError) return { isError: true, content: [{ type: 'text', text: `${e.code}: ${e.message}` }] };
      ctx.log.error({ err: e }, 'mcp tool failed');
      return { isError: true, content: [{ type: 'text', text: 'internal_error: unexpected server error' }] };
    }
  };
  /** Publish + update per user (all their tokens together). Throws a tool error, not HTTP 429: the call itself was fine. */
  const publishAllowed = () => {
    const r = limitsFor(ctx).publishPerUser.hit(actor.userId);
    if (!r.ok) throw new DomainError('rate_limited', `too many publishes; try again in ${r.retryAfterSec}s`);
  };
  const artifactUrl = (entitySlug: string, slug: string) => `${ctx.config.appUrl}${artifactPath(entitySlug, slug)}`;
  /** For an artifact the caller already passed an access check on. */
  const artifactUrlById = async (id: string) => `${ctx.config.appUrl}${await artifactPathById(ctx, id)}`;

  server.registerTool('list_entities', { description: 'Entities (organizations) you belong to or have content shared from.', inputSchema: {} },
    run(async () => (await listEntities(ctx, actor)).map(({ slug, name, role }) => ({ slug, name, role }))));

  const tagFilter = {
    tags: z.array(z.string()).optional().describe('Only items with these tags (case-insensitive)'),
    match: z.enum(['all', 'any']).optional().describe('all (default): every tag must be present; any: at least one'),
  };

  server.registerTool('list_projects', {
    description: 'Projects you can see in an entity, with their tags. Optionally filter by tags.',
    inputSchema: { entity: z.string(), ...tagFilter },
  }, run(async (a) => {
    const e = await resolveEntity(ctx, actor, a.entity);
    const projects = await listProjects(ctx, actor, e.id);
    const tags = await tagsFor(ctx, projects.map((p) => ({ type: 'project' as const, id: p.id })));
    return projects
      .map(({ id, slug, name }) => ({ slug, name, tags: tags.get(`project:${id}`) ?? [] }))
      .filter((p) => matchesTags(p.tags, a.tags, a.match));
  }));

  server.registerTool('list_artifacts', {
    description: 'Artifacts you can see in an entity, optionally within one project, with their tags. Optionally filter by tags.',
    inputSchema: { entity: z.string(), project: z.string().optional(), ...tagFilter },
  }, run(async (a) => {
    const e = await resolveEntity(ctx, actor, a.entity);
    const p = a.project ? await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: false }) : undefined;
    const rows = await listArtifacts(ctx, actor, { entityId: e.id, projectId: p?.id });
    const tags = await tagsFor(ctx, rows.map((r) => ({ type: 'artifact' as const, id: r.id })));
    return rows
      .map((r) => ({ artifact_id: r.id, slug: r.slug, title: r.title, kind: r.kind, tags: tags.get(`artifact:${r.id}`) ?? [], updated_at: r.updated_at, url: artifactUrl(e.slug, r.slug) }))
      .filter((r) => matchesTags(r.tags, a.tags, a.match));
  }));

  server.registerTool('publish_artifact', {
    description: 'Publish a new HTML or Markdown artifact. Omit project for an entity-level artifact; an unknown project name is created.',
    inputSchema: {
      entity: z.string(), project: z.string().optional(), title: z.string(), kind: z.enum(['html', 'markdown']), ...body,
      tags: z.array(z.string()).optional().describe('Tags to apply (entity-scoped; new names are created if you are an entity member)'),
    },
  }, run(async (a) => {
    publishAllowed();
    const files = toFiles(a.kind, a);
    validateArtifactInput(ctx, { title: a.title, kind: a.kind, files }); // before any side effect such as creating the project
    const e = await resolveEntity(ctx, actor, a.entity);
    if (a.tags?.length) await assertCanUseTags(ctx, actor, e.id, a.tags);
    const p = a.project ? await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: true }) : undefined;
    const { artifact, version } = await publishArtifact(ctx, actor, { entityId: e.id, projectId: p?.id, title: a.title, kind: a.kind, files, message: a.message });
    const tags = a.tags?.length ? await setTags(ctx, actor, { target: { type: 'artifact', id: artifact.id }, names: a.tags }) : [];
    return { artifact_id: artifact.id, version: version.number, entity: e.slug, project: p?.slug ?? null, tags, url: artifactUrl(e.slug, artifact.slug) };
  }));

  const expectedVersion = z.number().int().positive().optional()
    .describe('Refuse (conflict) unless this is still the latest version number — set it when others may publish too');

  server.registerTool('update_artifact', {
    description: 'Publish a new version of an existing artifact. Old versions are kept.',
    inputSchema: { artifact_id: z.string(), ...body, expected_version: expectedVersion },
  }, run(async (a) => {
    publishAllowed();
    const { artifact } = await getArtifact(ctx, actor, { artifactId: a.artifact_id });
    const version = await updateArtifact(ctx, actor, { artifactId: a.artifact_id, files: toFiles(artifact.kind, a), message: a.message, expectedVersion: a.expected_version });
    return { artifact_id: a.artifact_id, version: version.number, url: await artifactUrlById(a.artifact_id) };
  }));

  server.registerTool('list_versions', {
    description: 'Every version of an artifact, newest first: number, date, author, message, file count.',
    inputSchema: { artifact_id: z.string() },
  }, run(async (a) => (await listVersions(ctx, actor, { artifactId: a.artifact_id }))
    .map((v) => ({ version: v.number, created_at: v.created_at, author: v.author, message: v.message, files: v.files }))));

  server.registerTool('restore_version', {
    description: 'Make an old version current again: publishes its files as a new version ("Restored from vN"). Nothing is deleted. Requires editor access.',
    inputSchema: { artifact_id: z.string(), version: z.number().int().positive(), expected_version: expectedVersion },
  }, run(async (a) => {
    publishAllowed();
    const version = await restoreVersion(ctx, actor, { artifactId: a.artifact_id, version: a.version, expectedVersion: a.expected_version });
    return { artifact_id: a.artifact_id, version: version.number, url: await artifactUrlById(a.artifact_id) };
  }));

  server.registerTool('get_artifact', {
    description: 'Artifact metadata, file list, and the entry file text for one version (latest by default).',
    inputSchema: { artifact_id: z.string(), version: z.number().int().positive().optional() },
  }, run(async (a) => {
    const { artifact, version, files } = await getArtifact(ctx, actor, { artifactId: a.artifact_id, version: a.version });
    const entry = artifact.kind === 'html' ? 'index.html' : 'index.md';
    const { bytes } = await readArtifactFile(ctx, actor, { artifactId: a.artifact_id, version: version.number, path: entry });
    return {
      artifact_id: artifact.id, title: artifact.title, kind: artifact.kind, slug: artifact.slug, version: version.number,
      message: version.message, created_at: version.created_at, url: await artifactUrlById(artifact.id),
      files: files.map((f) => ({ path: f.path, content_type: f.contentType, size: f.size })),
      entry_text: new TextDecoder().decode(bytes),
    };
  }));

  server.registerTool('read_artifact_file', {
    description: 'Read one file of an artifact version. Text files come back as utf8, others as base64.',
    inputSchema: { artifact_id: z.string(), path: z.string(), version: z.number().int().positive().optional() },
  }, run(async (a) => {
    const { bytes, contentType } = await readArtifactFile(ctx, actor, { artifactId: a.artifact_id, version: a.version, path: a.path });
    return isTextPath(a.path)
      ? { path: a.path, content_type: contentType, encoding: 'utf8', content: new TextDecoder().decode(bytes) }
      : { path: a.path, content_type: contentType, encoding: 'base64', content: Buffer.from(bytes).toString('base64') };
  }));

  server.registerTool('set_tags', {
    description: 'Replace the tags on a project (target = project slug, with entity) or an artifact (target = artifact_id). Pass [] to clear. Requires editor access.',
    inputSchema: {
      target_type: z.enum(['project', 'artifact']),
      target: z.string().describe('Project slug or artifact id'),
      entity: z.string().optional().describe('Entity slug (required for projects)'),
      tags: z.array(z.string()),
    },
  }, run(async (a) => {
    let id = a.target;
    if (a.target_type === 'project') {
      if (!a.entity) throw new InvalidInput('entity is required for projects', 'entity');
      const e = await resolveEntity(ctx, actor, a.entity);
      id = (await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.target, createIfMissing: false })).id;
    }
    return { tags: await setTags(ctx, actor, { target: { type: a.target_type, id }, names: a.tags }) };
  }));

  const anchorSchema = z.object({
    file: z.string().describe('Artifact-relative file path, e.g. index.html'),
    quote: z.string().describe('Exact text the comment refers to (1-500 chars)'),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
  });

  server.registerTool('list_comments', {
    description: 'Review comments on an artifact: threads (with replies) visible on a version, latest by default. Threads from older versions carry forward; anchor_found tells whether the quoted text still exists in this version.',
    inputSchema: { artifact_id: z.string(), version: z.number().int().positive().optional(), unresolved_only: z.boolean().optional() },
  }, run(async (a) => {
    const threads = await listThreads(ctx, actor, { artifactId: a.artifact_id, version: a.version, unresolvedOnly: a.unresolved_only });
    return threads.map((t) => ({
      comment_id: t.root.id, body: t.root.deleted ? '(deleted)' : t.root.bodyText, author: t.root.author.name, created_at: t.root.createdAt,
      resolved: !!t.root.resolvedAt, on_version: t.onVersion, anchor: t.root.anchor, anchor_found: t.anchorFound,
      replies: t.replies.map((r) => ({ comment_id: r.id, body: r.bodyText, author: r.author.name, created_at: r.createdAt })),
    }));
  }));

  server.registerTool('add_comment', {
    description: 'Start a comment thread on an artifact (latest version by default). Optionally pin it to a quote from one of its files. Body is markdown.',
    inputSchema: { artifact_id: z.string(), body: z.string(), version: z.number().int().positive().optional(), anchor: anchorSchema.optional() },
  }, run(async (a) => {
    const c = await addComment(ctx, actor, { artifactId: a.artifact_id, version: a.version, body: a.body, anchor: a.anchor });
    return { comment_id: c.id };
  }));

  server.registerTool('reply_comment', {
    description: 'Reply to a comment thread (replying to a reply adds to the same thread). Body is markdown.',
    inputSchema: { comment_id: z.string(), body: z.string() },
  }, run(async (a) => {
    const c = await replyComment(ctx, actor, { commentId: a.comment_id, body: a.body });
    return { comment_id: c.id, thread_id: c.parent_id };
  }));

  server.registerTool('resolve_comment', {
    description: 'Mark a comment thread resolved (or reopen it with resolved: false). Use the thread\'s first comment id.',
    inputSchema: { comment_id: z.string(), resolved: z.boolean().default(true) },
  }, run(async (a) => {
    await setResolved(ctx, actor, { commentId: a.comment_id, resolved: a.resolved });
    return { comment_id: a.comment_id, resolved: a.resolved };
  }));

  server.registerTool('search', {
    description: 'Search accessible entities, projects and artifacts by title and artifact content. Title matches are prioritized ahead of content matches.',
    inputSchema: {
      query: z.string().min(1).max(200).describe('Literal case-insensitive search query'),
      entity: z.string().optional().describe('Limit search to one entity slug'),
      limit: z.number().int().min(1).max(50).optional().describe('Maximum number of results (default 20, max 50)'),
    },
  }, run(async (a) => {
    const e = a.entity ? await resolveEntity(ctx, actor, a.entity) : undefined;
    const rows = await omniSearch(ctx, actor, { q: a.query, entityId: e?.id, limit: a.limit });
    return rows.map((r) => ({
      type: r.type,
      match: r.match,
      title: r.title,
      slug: r.slug,
      entity: r.entitySlug,
      project: r.projectSlug ?? null,
      kind: r.kind ?? null,
      artifact_id: r.type === 'artifact' ? r.id : null,
      tags: r.tags,
      snippet: r.snippet ?? null,
      updated_at: r.updatedAt || null,
      url: `${ctx.config.appUrl}${r.href}`,
    }));
  }));

  return server;
}
