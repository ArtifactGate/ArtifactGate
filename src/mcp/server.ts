import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { deleteArtifact, getArtifact, listArtifacts, listVersions, moveArtifact, publishArtifact, readArtifactFile, restoreVersion, updateArtifact, validateArtifactInput, type FileInput, type OnCommit } from '@/domain/artifacts';
import { diffVersions, type FileDiff } from '@/domain/diff';
import type { Actor, Ctx } from '@/domain/ctx';
import { listEntities, resolveEntity } from '@/domain/entities';
import { beginUpload, claimUpload, commitHook, finishUpload, isCommitted, putUploadFile, releaseUpload, type UploadTarget } from '@/domain/uploads';
import { addComment, resolveThreads, type Anchor, deleteComment, editComment, getThread, listThreads, replyComment, setResolved } from '@/domain/comments';
import { claimableFeedback, claimDispatch, completeDispatch, countPendingDispatches, listDispatches, pendingDispatchesForArtifact } from '@/domain/dispatch';
import { assertCanUseTags, checkTagNames, matchesTags, setTags, tagsFor } from '@/domain/tags';
import { DomainError, InvalidInput, NotFound } from '@/domain/errors';
import { count, inSpan } from '@/ops/telemetry';
import { artifactPath, artifactPathById, folderPath, projectPath } from '@/domain/locate';
import { entryPath, isTextPath } from '@/domain/paths';
import { createProject, listProjects, renameProject, resolveProject, setProjectArchived } from '@/domain/projects';
import { createFolder, deleteFolder, listProjectFolders, renameFolder, resolveFolder, resolveFolderPath, sharedFolders, visibleFolderPath, visibleFolderPaths, type Folder } from '@/domain/folders';
import { LIMITS, limitsFor } from '@/ops/rate-limit';
import { omniSearch } from '@/domain/search';
import { clientVersions } from '@/content/downloads';
import pkg from '../../package.json';
import { artifactOfCall, notePresence } from '@/domain/presence';
import { attachSkills } from './skills';

const fileSchema = z.object({
  path: z.string().describe('Relative path, e.g. index.html or assets/app.css'),
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});
const body = {
  content: z.string().optional().describe('Single-file html/markdown body (becomes index.html or index.md)'),
  files: z.array(fileSchema).optional().describe('Multi-file site with index.html (html) or index.md (markdown); for kind "file": exactly one file of any type, usually base64 (image, PDF, audio, video, data, archive)'),
  message: z.string().optional().describe('Version note'),
};

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };

/** A cut list: the JSON array in the first block (what clients parse), how to get the rest as a second text block. */
class Page {
  constructor(readonly items: unknown[], readonly nextOffset: number | null) {}
}
/** Compact JSON: every reply lands in an agent's context, and indentation costs tokens (`ag` pretty-prints). */
const ok = (data: unknown): Result => {
  if (!(data instanceof Page)) return { content: [{ type: 'text', text: JSON.stringify(data) }] };
  const content: Result['content'] = [{ type: 'text', text: JSON.stringify(data.items) }];
  if (data.nextOffset !== null) content.push({ type: 'text', text: `More results: call again with offset ${data.nextOffset}.` });
  return { content };
};
const pageArgs = (defaultLimit: number) => ({
  limit: z.number().int().min(1).max(1000).optional().describe(`Maximum items (default ${defaultLimit}, max 1000); when more exist, a second text block gives the next offset`),
  offset: z.number().int().min(0).optional().describe('Skip this many items (from a previous reply\'s next offset)'),
});
function page<T>(items: T[], a: { limit?: number; offset?: number }, defaultLimit: number): Page {
  const from = a.offset ?? 0;
  const to = from + (a.limit ?? defaultLimit);
  return new Page(items.slice(from, to), to < items.length ? to : null);
}

/** Text a reply carries inline at most (get_artifact entry_text, read_artifact_file by default): ~50k tokens. */
const INLINE_BYTES = 200 * 1024;
/** Cuts `bytes` to at most `max` without splitting a UTF-8 character (text replies are decoded). */
function cutUtf8(bytes: Uint8Array, max: number): Uint8Array {
  if (bytes.byteLength <= max) return bytes;
  let end = max;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--; // never end just before a continuation byte
  return bytes.subarray(0, end);
}

function toFiles(kind: 'html' | 'markdown' | 'file', a: { content?: string; files?: FileInput[] }): FileInput[] {
  if ((a.content === undefined) === (a.files === undefined)) throw new InvalidInput('give exactly one of content or files');
  if (kind === 'file' && a.content !== undefined) throw new InvalidInput('a file artifact takes files: [{ path, content, encoding: "base64" }] (one file)');
  return a.content !== undefined ? [{ path: kind === 'html' ? 'index.html' : 'index.md', content: a.content, encoding: 'utf8' }] : a.files!;
}

/** A `file` artifact updated with text `content`: the given name, else the current one (never a .png name for text). */
function fileUpdatePath(given: string | undefined, current: string | undefined): string {
  if (given) return given;
  if (!current) throw new InvalidInput('pass path: the file name for this content');
  return current;
}

const DIFF_TEXT_MAX = 200_000; // characters of diff text across all files

/** A version diff for agents: per file status/kind/sizes and, for text, a unified diff (all files together capped;
 * past the cap a file says `diff_truncated: true` instead of carrying an empty diff that would read as "no change"). */
function serializeDiff(files: FileDiff[]): { files: Record<string, unknown>[]; truncated: boolean } {
  let budget = DIFF_TEXT_MAX;
  let truncated = false;
  const out = files.filter((f) => f.status !== 'same').map((f) => {
    let diff: string | undefined;
    let cut = false;
    if (f.kind === 'text' && f.hunks) {
      if (budget <= 0) {
        cut = true;
      } else {
        const text = f.hunks.map((h) => (h.type === 'skip' ? `@@ ${h.count} unchanged line(s) @@` : h.lines.map((l) => `${h.type === 'add' ? '+' : h.type === 'del' ? '-' : ' '}${l}`).join('\n'))).join('\n');
        cut = text.length > budget;
        // Cut at a line end, never inside a character.
        diff = cut ? text.slice(0, Math.max(text.lastIndexOf('\n', budget), 0)) : text;
        budget -= cut ? budget : text.length;
      }
      if (cut) truncated = true;
    }
    return {
      path: f.path, status: f.status, kind: f.kind,
      ...(f.fromPath && { from_path: f.fromPath }),
      ...(f.fromSize !== undefined && { from_size: f.fromSize }), ...(f.toSize !== undefined && { to_size: f.toSize }),
      ...(f.fromSha && { from_sha: f.fromSha }), ...(f.toSha && { to_sha: f.toSha }),
      ...(diff !== undefined && { diff }),
      ...(cut && { diff_truncated: true }),
    };
  });
  return { files: out, truncated };
}

/** One MCP server per request/actor; tools are thin wrappers over src/domain. */
/** The dispatch tools already show the queue; capabilities is a setup call. */
const NO_HINT = new Set(['list_dispatches', 'claim_dispatch', 'complete_dispatch', 'capabilities']);
const HINT_TTL_MS = 30_000;
const hintCache = new WeakMap<Ctx, Map<string, { at: number; text: Promise<string | null> }>>();

/**
 * The note added after a tool's own result: how much queued review feedback this agent could claim (claimableFeedback),
 * at most one lookup per user every 30 s. A second content block, so the first stays the plain JSON result.
 */
export function feedbackHint(ctx: Ctx, actor: Actor, now = Date.now()): Promise<string | null> {
  let byUser = hintCache.get(ctx);
  if (!byUser) hintCache.set(ctx, (byUser = new Map()));
  const key = `${actor.userId}:${actor.tokenScope ?? ''}:${actor.tokenEntityId ?? ''}:${actor.tokenProjectId ?? ''}`;
  const hit = byUser.get(key);
  if (hit && now - hit.at < HINT_TTL_MS) return hit.text;
  const text = claimableFeedback(ctx, actor, now).then(({ count, oldest, more }) => {
    if (!count) return null;
    const age = oldest ? ` (oldest queued ${ago(now - Date.parse(oldest))})` : '';
    return `Review feedback: ${more ? '100+' : count} item${count === 1 ? '' : 's'} queued for agents${age}. Claim with claim_dispatch (ag claim), or see list_dispatches (ag inbox).`;
  });
  byUser.set(key, { at: now, text });
  text.catch(() => byUser.delete(key));
  return text;
}
const ago = (ms: number) => (ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min ago` : ms < 172_800_000 ? `${Math.round(ms / 3_600_000)} h ago` : `${Math.round(ms / 86_400_000)} days ago`);
export const forgetFeedbackHints = (ctx: Ctx) => hintCache.delete(ctx);

/**
 * Feature families `capabilities` advertises, each backed by the tools (or `tool.parameter`s) that provide it: a family
 * is listed only while all of them are registered, so the list can't drift from the tools.
 */
const FAMILIES: Record<string, string[]> = {
  comments: ['list_comments', 'add_comment', 'reply_comment', 'resolve_comment'],
  feedback_dispatch: ['list_dispatches', 'claim_dispatch', 'complete_dispatch'],
  tags: ['set_tags'],
  search: ['search'],
  version_diff: ['diff_versions'],
  expected_version: ['update_artifact.expected_version'],
  partial_update: ['update_artifact.partial', 'update_artifact.remove'],
  staged_upload: ['begin_upload', 'upload_file', 'commit_upload'],
  paged_lists: ['list_artifacts.offset', 'list_projects.offset', 'list_versions.offset', 'list_comments.offset'],
  folders: ['list_folders', 'create_folder', 'rename_folder', 'delete_folder', 'move_artifact', 'publish_artifact.folder'],
  partial_reads: ['read_artifact_file.offset', 'read_artifact_file.max_bytes'],
};

export function buildMcpServer(ctx: Ctx, actor: Actor): McpServer {
  const server = new McpServer({ name: 'artifactgate', version: pkg.version });
  attachSkills(server); // the agent skill over the MCP Skills extension
  /** Every registered tool → its parameter names (for `capabilities`). */
  const registered = new Map<string, Set<string>>();
  const outcomeOf = (r: Result) => (r.isError ? (/^([a-z_]+):/.exec(r.content[0]?.text ?? '')?.[1] ?? 'error') : 'ok');
  // Every tool call: a span named after the tool and a counter by outcome (no-ops unless OpenTelemetry is on).
  // Successful replies also carry a short note when review feedback is queued for this agent (feedbackHint).
  const registerTool = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: unknown, handler: (...a: unknown[]) => Promise<Result>) => {
    registered.set(name, new Set(Object.keys((config as { inputSchema?: object }).inputSchema ?? {})));
    return registerTool(name, config as never, (async (...a: unknown[]) => inSpan(`mcp ${name}`, { 'mcp.tool': name }, async () => {
      const r = await handler(...a);
      count('mcpCalls', { tool: name, outcome: outcomeOf(r) });
      if (r.isError) return r;
      // Agent presence: an API-token call that named an artifact shows the agent in that artifact's viewer.
      const presenceOn = artifactOfCall(a[0], r.content[0]?.text);
      if (presenceOn) await notePresence(ctx, actor, presenceOn, name);
      if (NO_HINT.has(name)) return r;
      const hint = await feedbackHint(ctx, actor).catch((err) => { ctx.log.warn({ err }, 'feedback hint failed'); return null; });
      return hint ? { ...r, content: [...r.content, { type: 'text' as const, text: hint }] } : r;
    }, (r) => (outcomeOf(r) === 'internal_error' ? 'internal_error' : null))) as never);
  }) as typeof server.registerTool;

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
  const publishAllowed = async () => {
    const r = await limitsFor(ctx).publishPerUser.hit(actor.userId);
    if (!r.ok) throw new DomainError('rate_limited', `too many publishes; try again in ${r.retryAfterSec}s`);
  };
  const artifactUrl = (entitySlug: string, slug: string) => `${ctx.config.appUrl}${artifactPath(entitySlug, slug)}`;
  /** For an artifact the caller already passed an access check on. */
  const artifactUrlById = async (id: string) => `${ctx.config.appUrl}${await artifactPathById(ctx, id)}`;

  // Shared, described parameters: agents can't guess that `entity` is a slug from list_entities.
  const entityArg = z.string().describe('Entity slug (from list_entities)');
  const artifactIdArg = z.string().describe('Artifact id (artifact_id from list_artifacts, search or a publish)');
  const versionArg = z.number().int().positive().optional().describe('Version number (default: the latest)');

  server.registerTool('list_entities', { description: 'Entities (organizations) you belong to or have content shared from.', inputSchema: {} },
    run(async () => (await listEntities(ctx, actor)).map(({ slug, name, role }) => ({ slug, name, role }))));

  const tagFilter = {
    tags: z.array(z.string()).optional().describe('Only items with these tags (case-insensitive)'),
    match: z.enum(['all', 'any']).optional().describe('all (default): every tag must be present; any: at least one'),
  };

  server.registerTool('list_projects', {
    description: 'Projects you can see in an entity, with their tags. Optionally filter by tags. Archived projects are left out unless include_archived.',
    inputSchema: { entity: entityArg, ...tagFilter, include_archived: z.boolean().optional().describe('Also list archived projects (read-only: no new artifacts or versions)'), ...pageArgs(200) },
  }, run(async (a) => {
    const e = await resolveEntity(ctx, actor, a.entity);
    const projects = (await listProjects(ctx, actor, e.id)).filter((p) => a.include_archived || !p.archived_at);
    const tags = await tagsFor(ctx, projects.map((p) => ({ type: 'project' as const, id: p.id })));
    return page(projects
      .map(({ id, slug, name, archived_at }) => ({ slug, name, tags: tags.get(`project:${id}`) ?? [], archived: !!archived_at }))
      .filter((p) => matchesTags(p.tags, a.tags, a.match)), a, 200);
  }));

  const projectRef = { entity: entityArg, project: z.string().describe('Project slug or name') };
  const findProject = async (a: { entity: string; project: string }) =>
    resolveProject(ctx, actor, { entityId: (await resolveEntity(ctx, actor, a.entity)).id, projectSlug: a.project, createIfMissing: false });

  server.registerTool('create_project', {
    description: 'Create a project in an entity (you become its owner). publish_artifact also creates unknown projects; use this to set one up first.',
    inputSchema: { entity: entityArg, name: z.string() },
  }, run(async (a) => {
    await publishAllowed(); // creates something: same budget as publishing
    const e = await resolveEntity(ctx, actor, a.entity);
    const p = await createProject(ctx, actor, { entityId: e.id, name: a.name });
    return { project: p.slug, name: p.name, url: `${ctx.config.appUrl}${projectPath(e.slug, p.slug)}` };
  }));

  server.registerTool('capabilities', {
    description: 'What this server accepts: upload size limit, artifact kinds, rate limits, the tool families it has, your token\'s scope, and the latest `ag` CLI and skill versions (clients). Call it once per session: before large or unusual publishes, and to check your skill is current.',
    inputSchema: {},
  }, run(async () => ({
    max_upload_bytes: ctx.config.maxUploadBytes,
    kinds: { html: 'site with index.html', markdown: 'site with index.md', file: 'exactly one file of any type (images, PDF, audio, video in the browser; others as a download)' },
    rate_limits: { calls_per_minute_per_token: LIMITS.mcpPerToken.max, publishes_per_minute_per_user: LIMITS.publishPerUser.max },
    tools: Object.keys(FAMILIES).filter((f) => FAMILIES[f].every((t) => {
      const [tool, param] = t.split('.');
      return registered.get(tool) && (!param || registered.get(tool)!.has(param));
    })),
    token: { scope: actor.tokenScope ?? null, entity_narrowed: !!actor.tokenEntityId, project_narrowed: !!actor.tokenProjectId },
    // Latest client files on this server: an older `ag` or skill should be downloaded again.
    clients: await clientVersions().then((v) => ({
      ag: { version: v.ag, download: `${ctx.config.appUrl}/downloads/ag.mjs` },
      skill: { version: v.skill, download: `${ctx.config.appUrl}/downloads/SKILL.md`, package: `${ctx.config.appUrl}/downloads/artifactgate.skill` },
    })),
  })));

  server.registerTool('rename_project', {
    description: 'Change a project\'s display name (its slug and links stay). Requires owner.',
    inputSchema: { ...projectRef, name: z.string() },
  }, run(async (a) => {
    const p = await findProject(a);
    await renameProject(ctx, actor, { projectId: p.id, name: a.name });
    return { project: p.slug, name: a.name.trim() };
  }));

  for (const [tool, archived] of [['archive_project', true], ['unarchive_project', false]] as const) {
    server.registerTool(tool, {
      description: archived
        ? 'Archive a project: hidden from lists, and no new artifacts or versions until unarchived (reading and comments still work). Requires owner.'
        : 'Unarchive a project so it takes new artifacts and versions again. Requires owner.',
      inputSchema: projectRef,
    }, run(async (a) => {
      const p = await findProject(a);
      await setProjectArchived(ctx, actor, { projectId: p.id, archived });
      return { project: p.slug, archived };
    }));
  }

  // ── Folders: two levels inside a project, each shareable on its own ──
  const folderArg = z.string().describe('Folder path inside the project: "reports" or "reports/2026" (slug or name per level). Without project: the folder\'s slug (for folders shared with you on their own)');
  /** The folder named by (entity, project?, folder); `create` makes missing levels (with a project only). */
  const findFolder = async (a: { entity: string; project?: string; folder: string }, create = false): Promise<Folder> => {
    const e = await resolveEntity(ctx, actor, a.entity);
    if (!a.project) return resolveFolder(ctx, actor, { entityId: e.id, folder: a.folder });
    const p = await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: create });
    return resolveFolderPath(ctx, actor, { projectId: p.id, path: a.folder, createIfMissing: create });
  };
  /** The folder path as the caller may see it (slugs, outermost first), or null: pass it back as `folder`. */
  const folderOf = async (folderId: string | null) => (await visibleFolderPath(ctx, actor, folderId)).map((c) => c.slug).join('/') || null;
  const folderUrl = (entitySlug: string, slug: string) => `${ctx.config.appUrl}${folderPath(entitySlug, slug)}`;

  server.registerTool('list_folders', {
    description: 'Folders you can see: every folder of a project (parents before their subfolders), or without project the folders shared with you on their own and their subfolders. `path` is what other tools take as `folder`.',
    inputSchema: { entity: entityArg, project: z.string().optional().describe('Project slug or name'), ...pageArgs(200) },
  }, run(async (a) => {
    const e = await resolveEntity(ctx, actor, a.entity);
    let rows: (Folder & { role: string })[];
    if (a.project) {
      const p = await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: false });
      rows = await listProjectFolders(ctx, actor, p.id);
    } else {
      rows = [];
      for (const f of await sharedFolders(ctx, actor, e.id)) {
        rows.push(...(await listProjectFolders(ctx, actor, f.project_id)).filter((x) => x.id === f.id || x.parent_id === f.id));
      }
    }
    const paths = await visibleFolderPaths(ctx, actor, rows.map((r) => r.id));
    return page(rows.map((f) => ({
      path: (paths.get(f.id) ?? []).map((c) => c.slug).join('/'), name: f.name, slug: f.slug, role: f.role,
      // In project lists, `path` is project-relative; without a project, a top folder's slug is its path.
      url: folderUrl(e.slug, f.slug),
    })), a, 200);
  }));

  server.registerTool('create_folder', {
    description: 'Create a folder at a project\'s root, or a subfolder inside a top-level folder (two levels at most). You own it and can share it on its own. Requires editor on where it goes. publish_artifact also creates missing folders.',
    inputSchema: { entity: entityArg, project: z.string().optional().describe('Project slug or name (omit to create inside `parent` given by slug)'), parent: z.string().optional().describe('Top-level folder to create it in (path inside the project, or its slug without project)'), name: z.string() },
  }, run(async (a) => {
    await publishAllowed(); // creates something: same budget as publishing
    const e = await resolveEntity(ctx, actor, a.entity);
    let f: Folder;
    if (a.parent) {
      const parent = await findFolder({ entity: a.entity, project: a.project, folder: a.parent });
      f = await createFolder(ctx, actor, { parentId: parent.id, name: a.name });
    } else {
      if (!a.project) throw new InvalidInput('give project (and optionally parent)', 'project');
      const p = await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: false });
      f = await createFolder(ctx, actor, { projectId: p.id, name: a.name });
    }
    return { folder: await folderOf(f.id), name: f.name, slug: f.slug, url: folderUrl(e.slug, f.slug) };
  }));

  server.registerTool('rename_folder', {
    description: 'Change a folder\'s display name (its slug and links stay). Requires editor on the folder.',
    inputSchema: { entity: entityArg, project: z.string().optional(), folder: folderArg, name: z.string() },
  }, run(async (a) => {
    const f = await findFolder(a);
    await renameFolder(ctx, actor, { folderId: f.id, name: a.name });
    return { folder: await folderOf(f.id), name: a.name.trim() };
  }));

  server.registerTool('delete_folder', {
    description: 'Delete a folder with everything in it (its subfolders and artifacts). An owner can restore it, with everything, from the entity page for 30 days; then it is purged. Requires owner on the folder.',
    inputSchema: { entity: entityArg, project: z.string().optional(), folder: folderArg },
  }, run(async (a) => {
    const f = await findFolder(a);
    const r = await deleteFolder(ctx, actor, f.id);
    return { deleted: true, artifacts: r.artifacts, folders: r.folders, restorable_days: 30 };
  }));

  server.registerTool('move_artifact', {
    description: 'Move an artifact: into a folder, to a project\'s root, or out of projects (no_project: true). Access follows the place: people with access to where it lands can see it, those of where it left lose that access. Requires owner on the artifact and on the project or folder it leaves, and editor on where it lands.',
    inputSchema: {
      artifact_id: artifactIdArg, entity: z.string().optional().describe('Entity slug (needed with project or folder)'),
      project: z.string().optional().describe('Target project slug or name (its root, or with folder: where the folder is)'),
      folder: folderArg.optional(), no_project: z.boolean().optional().describe('Make it an entity-level artifact with its own sharing'),
    },
  }, run(async (a) => {
    if (a.no_project) {
      if (a.project || a.folder) throw new InvalidInput('no_project leaves out project and folder', 'no_project');
      await moveArtifact(ctx, actor, { artifactId: a.artifact_id, toProjectId: null });
    } else {
      if (!a.entity || (!a.project && !a.folder)) throw new InvalidInput('give entity and project and/or folder, or no_project: true', 'project');
      if (a.folder) {
        const f = await findFolder({ entity: a.entity, project: a.project, folder: a.folder });
        await moveArtifact(ctx, actor, { artifactId: a.artifact_id, toFolderId: f.id });
      } else {
        const e = await resolveEntity(ctx, actor, a.entity);
        const p = await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project!, createIfMissing: false });
        await moveArtifact(ctx, actor, { artifactId: a.artifact_id, toProjectId: p.id, toFolderId: null });
      }
    }
    const { artifact } = await getArtifact(ctx, actor, { artifactId: a.artifact_id });
    return { artifact_id: artifact.id, folder: await folderOf(artifact.folder_id), url: await artifactUrlById(artifact.id) };
  }));

  server.registerTool('list_artifacts', {
    description: 'Artifacts you can see in an entity, optionally within one project (all its folders) or one folder (just that folder), with their tags and folder. Optionally filter by tags.',
    inputSchema: { entity: entityArg, project: z.string().optional().describe('Project slug or name; omit for every artifact in the entity'), folder: folderArg.optional(), ...tagFilter, ...pageArgs(200) },
  }, run(async (a) => {
    const e = await resolveEntity(ctx, actor, a.entity);
    const f = a.folder ? await findFolder({ entity: a.entity, project: a.project, folder: a.folder }) : undefined;
    const p = !f && a.project ? await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: false }) : undefined;
    const rows = await listArtifacts(ctx, actor, f ? { folderId: f.id } : { entityId: e.id, projectId: p?.id });
    const tags = await tagsFor(ctx, rows.map((r) => ({ type: 'artifact' as const, id: r.id })));
    const folders = await visibleFolderPaths(ctx, actor, rows.map((r) => r.folder_id));
    return page(rows
      .map((r) => ({
        artifact_id: r.id, slug: r.slug, title: r.title, kind: r.kind, folder: (r.folder_id && folders.get(r.folder_id)?.map((c) => c.slug).join('/')) || null,
        tags: tags.get(`artifact:${r.id}`) ?? [], updated_at: r.updated_at, url: artifactUrl(e.slug, r.slug),
      }))
      .filter((r) => matchesTags(r.tags, a.tags, a.match)), a, 200);
  }));

  server.registerTool('publish_artifact', {
    description: 'Publish a new artifact: an HTML or Markdown site, or kind "file" for a single file of any type (image, PDF, audio/video show in the browser; anything else is offered as a download). Omit project for an entity-level artifact; an unknown project name is created. folder files it in a folder of that project (missing folders are created); without project, folder is the slug of a folder shared with you.',
    inputSchema: {
      entity: entityArg, project: z.string().optional(), folder: folderArg.optional(), title: z.string(), kind: z.enum(['html', 'markdown', 'file']), ...body,
      tags: z.array(z.string()).optional().describe('Tags to apply (entity-scoped; new names are created if you are an entity member)'),
    },
  }, run(async (a) => {
    await publishAllowed();
    return doPublish(a, toFiles(a.kind, a));
  }));

  type PublishArgs = { entity: string; project?: string; folder?: string; title: string; kind: 'html' | 'markdown' | 'file'; message?: string; tags?: string[] };
  async function doPublish(a: PublishArgs, files: FileInput[], onCommit?: OnCommit) {
    validateArtifactInput(ctx, { title: a.title, kind: a.kind, files }); // before any side effect such as creating the project
    const e = await resolveEntity(ctx, actor, a.entity);
    if (a.tags?.length) {
      checkTagNames(a.tags); // names and count first: nothing is published when the tag list would be refused
      await assertCanUseTags(ctx, actor, e.id, a.tags);
    }
    const p = a.project ? await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: true }) : undefined;
    const f = a.folder ? await findFolder({ entity: a.entity, project: a.project, folder: a.folder }, true) : undefined;
    const { artifact, version } = await publishArtifact(ctx, actor, { entityId: e.id, projectId: p?.id, folderId: f?.id, title: a.title, kind: a.kind, files, message: a.message, onCommit });
    const tags = a.tags?.length ? await setTags(ctx, actor, { target: { type: 'artifact', id: artifact.id }, names: a.tags }) : [];
    return {
      artifact_id: artifact.id, version: version.number, entity: e.slug, project: p?.slug ?? null,
      ...(f && { folder: await folderOf(f.id) }), tags, url: artifactUrl(e.slug, artifact.slug),
    };
  }

  const expectedVersion = z.number().int().positive().optional()
    .describe('Refuse (conflict) unless this is still the latest version number — set it when others may publish too');

  const partial = {
    partial: z.boolean().optional().describe('Keep the current files you do not send: sent files replace or add paths (e.g. only data.json of a daily report)'),
    remove: z.array(z.string()).optional().describe('With partial: paths to drop from the new version'),
  };

  server.registerTool('update_artifact', {
    description: 'Publish a new version of an existing artifact. Old versions are kept. By default the new version holds exactly the files sent; with partial: true, only changed files need sending.',
    inputSchema: {
      artifact_id: artifactIdArg, ...body, expected_version: expectedVersion, ...partial,
      path: z.string().optional().describe('Kind "file" with `content`: the file name for it (default: the current name). ag update sends it'),
    },
  }, run(async (a) => {
    await publishAllowed();
    const { artifact, files: current } = await getArtifact(ctx, actor, { artifactId: a.artifact_id });
    // A `file` artifact updated with text `content` keeps its file name (e.g. `ag update` with a .txt or .csv).
    const files = artifact.kind === 'file' && a.content !== undefined && a.files === undefined
      ? [{ path: fileUpdatePath(a.path, current[0]?.path), content: a.content, encoding: 'utf8' as const }]
      : a.partial && a.content === undefined && a.files === undefined ? [] // only removing
        : toFiles(artifact.kind, a);
    return doUpdate(a, files);
  }));

  type UpdateArgs = { artifact_id: string; message?: string; expected_version?: number; partial?: boolean; remove?: string[] };
  async function doUpdate(a: UpdateArgs, files: FileInput[], onCommit?: OnCommit) {
    const version = await updateArtifact(ctx, actor, { artifactId: a.artifact_id, files, partial: a.partial, remove: a.remove, message: a.message, expectedVersion: a.expected_version, onCommit });
    return { artifact_id: a.artifact_id, version: version.number, url: await artifactUrlById(a.artifact_id) };
  }

  // ── Staged uploads: big artifacts without one huge JSON body, and unchanged files never sent twice ──
  const stagedFile = z.object({ path: z.string(), sha256: z.string().describe('Lowercase hex sha256 of the bytes'), size: z.number().int().nonnegative() });
  server.registerTool('begin_upload', {
    description: 'Start a staged upload for a large artifact (or any time files are big or many). Declare every file by path, sha256 and size, plus what to publish: entity/title/kind (new artifact, same fields as publish_artifact) or artifact_id (new version). Returns upload_id and `missing`: only the contents the server lacks. Send each missing file as raw bytes with HTTP PUT to upload_url (same Bearer token), or base64 via upload_file, then call commit_upload. Pass idempotency_key to make retries safe.',
    inputSchema: {
      entity: z.string().optional(), project: z.string().optional(), folder: folderArg.optional(), title: z.string().optional(), kind: z.enum(['html', 'markdown', 'file']).optional(),
      tags: z.array(z.string()).optional(), artifact_id: z.string().optional().describe('Set for a new version of this artifact instead of a new artifact'),
      expected_version: expectedVersion, message: z.string().optional().describe('Version note'), ...partial,
      files: z.array(stagedFile), idempotency_key: z.string().optional().describe('8-128 characters; the same key with the same request returns the same upload'),
    },
  }, run(async (a) => {
    await publishAllowed(); // same budget as publishing: begins pin storage until they expire
    let target: UploadTarget;
    let request: Record<string, unknown>;
    if (a.artifact_id) {
      if (a.entity || a.project || a.folder || a.title || a.kind || a.tags) throw new InvalidInput('with artifact_id, leave out entity, project, folder, title, kind and tags');
      const { artifact } = await getArtifact(ctx, actor, { artifactId: a.artifact_id });
      target = { mode: 'update', artifactId: artifact.id, kind: artifact.kind, partial: a.partial };
      request = { artifact_id: artifact.id, message: a.message, expected_version: a.expected_version, partial: a.partial, remove: a.remove };
    } else {
      if (a.partial || a.remove) throw new InvalidInput('partial and remove need artifact_id (a new version)');
      if (!a.entity || !a.title || !a.kind) throw new InvalidInput('a new artifact needs entity, title and kind (or pass artifact_id for a new version)');
      if (!a.title.trim()) throw new InvalidInput('title required', 'title');
      const e = await resolveEntity(ctx, actor, a.entity);
      if (a.tags?.length) {
        checkTagNames(a.tags);
        await assertCanUseTags(ctx, actor, e.id, a.tags);
      }
      // An unknown project is created at commit (like publish_artifact); any other error (archived, DB) is real.
      const p = a.project ? await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: false }).catch((err) => { if (err instanceof NotFound) return undefined; throw err; }) : undefined;
      // Likewise a missing folder (in a project) is created at commit; an existing one is authorized now.
      const f = !a.folder || (a.project && !p) ? undefined
        : await findFolder({ entity: a.entity, project: a.project, folder: a.folder }).catch((err) => { if (err instanceof NotFound && a.project) return undefined; throw err; });
      target = { mode: 'publish', entityId: e.id, projectId: p?.id, folderId: f?.id, kind: a.kind };
      request = { entity: a.entity, project: a.project, folder: a.folder, title: a.title, kind: a.kind, tags: a.tags, message: a.message };
    }
    const r = await beginUpload(ctx, actor, { target, request, files: a.files, idempotencyKey: a.idempotency_key });
    return {
      upload_id: r.uploadId, missing: r.missing, expires_at: r.expiresAt, reused: r.reused,
      upload_url: `${ctx.config.appUrl}/api/uploads/${r.uploadId}/files/{sha256}`,
    };
  }));

  server.registerTool('upload_file', {
    description: 'Send one file of a staged upload as base64 (for clients that cannot do an HTTP PUT to upload_url). The bytes must match the declared sha256 and size.',
    inputSchema: { upload_id: z.string(), sha256: z.string(), content: z.string().describe('base64 bytes') },
  }, run(async (a) => {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(a.content)) throw new InvalidInput('content must be base64', 'content');
    return putUploadFile(ctx, actor, { uploadId: a.upload_id, sha256: a.sha256, bytes: new Uint8Array(Buffer.from(a.content, 'base64')) });
  }));

  server.registerTool('commit_upload', {
    description: 'Publish a staged upload once every missing file was sent: a new artifact or a new version, with the same result as publish_artifact / update_artifact. Repeating it returns the first result (never publishes twice).',
    inputSchema: { upload_id: z.string() },
  }, run(async (a) => {
    const claim = await claimUpload(ctx, actor, a.upload_id);
    if ('done' in claim) return claim.done;
    let result;
    try {
      result = claim.target.mode === 'update'
        ? await doUpdate(claim.request as UpdateArgs, claim.files, commitHook(a.upload_id))
        : await doPublish(claim.request as PublishArgs, claim.files, commitHook(a.upload_id));
    } catch (e) {
      // Published but something after it failed (tags, url): the upload stays committed, a retry returns the result.
      if (!(await isCommitted(ctx, a.upload_id))) await releaseUpload(ctx, a.upload_id);
      throw e;
    }
    await finishUpload(ctx, a.upload_id, result);
    return result;
  }));

  server.registerTool('list_versions', {
    description: 'Every version of an artifact, newest first: number, date, author, message, file count.',
    inputSchema: { artifact_id: artifactIdArg, ...pageArgs(100) },
  }, run(async (a) => page((await listVersions(ctx, actor, { artifactId: a.artifact_id }))
    .map((v) => ({ version: v.number, created_at: v.created_at, author: v.author, message: v.message, files: v.files })), a, 100)));

  server.registerTool('diff_versions', {
    description: 'What changed between two versions: each added/removed/changed/renamed file, with a unified diff for text files (+ added, - removed; all diffs together capped at 200 KB, then truncated: true). Binary files show sizes and short hashes.',
    inputSchema: { artifact_id: artifactIdArg, from: z.number().int().positive(), to: z.number().int().positive().optional().describe('Default: the latest version') },
  }, run(async (a) => {
    const lim = await limitsFor(ctx).diffPerUser.hit(actor.userId); // each diff can read and compare many files
    if (!lim.ok) throw new DomainError('rate_limited', `too many diffs; try again in ${lim.retryAfterSec}s`);
    const to = a.to ?? (await getArtifact(ctx, actor, { artifactId: a.artifact_id })).version.number;
    const d = await diffVersions(ctx, actor, { artifactId: a.artifact_id, from: a.from, to, format: false });
    return { artifact_id: a.artifact_id, from: a.from, to, ...serializeDiff(d.files) };
  }));

  server.registerTool('delete_artifact', {
    description: 'Delete an artifact. It can be restored from the entity\'s Deleted list for 30 days, then it is purged. Requires owner.',
    inputSchema: { artifact_id: artifactIdArg },
  }, run(async (a) => {
    await deleteArtifact(ctx, actor, a.artifact_id);
    return { artifact_id: a.artifact_id, deleted: true, restorable_days: 30 };
  }));

  server.registerTool('restore_version', {
    description: 'Make an old version current again: publishes its files as a new version ("Restored from vN"). Nothing is deleted. Requires editor access.',
    inputSchema: { artifact_id: artifactIdArg, version: z.number().int().positive(), expected_version: expectedVersion },
  }, run(async (a) => {
    await publishAllowed();
    const version = await restoreVersion(ctx, actor, { artifactId: a.artifact_id, version: a.version, expectedVersion: a.expected_version });
    return { artifact_id: a.artifact_id, version: version.number, url: await artifactUrlById(a.artifact_id) };
  }));

  server.registerTool('get_artifact', {
    description: 'Artifact metadata, file list (path, type, size, sha256), and the entry file text for one version (latest by default). entry_text is null when the entry is binary (a "file" artifact\'s image, PDF, …), and cut at 200 KB (entry_truncated: true): read files with read_artifact_file.',
    inputSchema: { artifact_id: artifactIdArg, version: versionArg },
  }, run(async (a) => {
    const { artifact, version, files } = await getArtifact(ctx, actor, { artifactId: a.artifact_id, version: a.version });
    const entry = entryPath(artifact.kind, files.map((f) => f.path));
    // Binary entries aren't read at all: a 25 MB video would be loaded only to be dropped.
    const [bytes, pendingDispatches] = await Promise.all([
      isTextPath(entry) ? readArtifactFile(ctx, actor, { artifactId: a.artifact_id, version: version.number, path: entry }).then((r) => r.bytes) : null,
      countPendingDispatches(ctx, artifact.id),
    ]);
    const shown = bytes && cutUtf8(bytes, INLINE_BYTES);
    return {
      artifact_id: artifact.id, title: artifact.title, kind: artifact.kind, slug: artifact.slug, version: version.number,
      message: version.message, created_at: version.created_at, url: await artifactUrlById(artifact.id),
      folder: await folderOf(artifact.folder_id),
      pending_dispatches: pendingDispatches,
      files: files.map((f) => ({ path: f.path, content_type: f.contentType, size: f.size, sha256: f.sha256 })), // sha256: compare before re-sending (ag watch)
      entry_text: shown ? new TextDecoder().decode(shown) : null,
      ...(bytes && shown && shown.byteLength < bytes.byteLength && { entry_truncated: true }),
    };
  }));

  server.registerTool('read_artifact_file', {
    description: 'Read one file of an artifact version: text as utf8, anything else as base64. Returns at most max_bytes (default 200 KB) from offset; size is the whole file, and truncated: true with next_offset means there is more. Prefer small reads of large binaries: base64 is 4/3 the bytes.',
    inputSchema: {
      artifact_id: artifactIdArg, path: z.string().describe('File path as listed by get_artifact'), version: versionArg,
      offset: z.number().int().min(0).optional().describe('First byte to return (default 0)'),
      max_bytes: z.number().int().min(1).optional().describe(`Most bytes to return (default ${INLINE_BYTES}); text is cut at a character boundary`),
    },
  }, run(async (a) => {
    const { bytes, contentType } = await readArtifactFile(ctx, actor, { artifactId: a.artifact_id, version: a.version, path: a.path });
    const text = isTextPath(a.path);
    const from = Math.min(a.offset ?? 0, bytes.byteLength);
    if (text && from > 0 && (bytes[from] & 0xc0) === 0x80) throw new InvalidInput('offset is inside a character: use a next_offset from an earlier reply', 'offset');
    const rest = bytes.subarray(from);
    const max = a.max_bytes ?? INLINE_BYTES;
    const part = text ? cutUtf8(rest, max) : rest.subarray(0, max);
    const end = from + part.byteLength;
    return {
      path: a.path, content_type: contentType, size: bytes.byteLength,
      encoding: text ? 'utf8' : 'base64',
      content: text ? new TextDecoder().decode(part) : Buffer.from(part).toString('base64'),
      ...(from > 0 && { offset: from }),
      ...(end < bytes.byteLength && { truncated: true, next_offset: end }),
    };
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

  // One object (not a union) so a wrong combination gets the domain's plain message, and unknown keys are dropped as before.
  const anchorSchema = z.object({
    file: z.string().describe('Artifact-relative file path, e.g. index.html (for a region: the image of a file artifact)'),
    quote: z.string().optional().describe('Text anchor: exact text the comment refers to (1-500 chars)'),
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    region: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional()
      .describe('Image anchor instead of a quote: fractions (0-1) of the image width/height from its top-left corner; w = h = 0 marks a point'),
  }).describe('Either {file, quote} or {file, region}');

  const serializeThread = (t: Awaited<ReturnType<typeof listThreads>>[number]) => ({
    comment_id: t.root.id, body: t.root.deleted ? '(deleted)' : t.root.bodyText, author: t.root.author.name, created_at: t.root.createdAt,
    resolved: !!t.root.resolvedAt, on_version: t.onVersion, anchor: t.root.anchor, anchor_found: t.anchorFound,
    replies: t.replies.map((r) => ({ comment_id: r.id, body: r.bodyText, author: r.author.name, created_at: r.createdAt })),
  });
  const resolveScope = async (a: { entity?: string; project?: string }) => {
    if (a.project && !a.entity) throw new InvalidInput('entity is required when project is set', 'entity');
    const e = a.entity ? await resolveEntity(ctx, actor, a.entity) : undefined;
    const p = e && a.project ? await resolveProject(ctx, actor, { entityId: e.id, projectSlug: a.project, createIfMissing: false }) : undefined;
    return { entityId: e?.id, projectId: p?.id };
  };
  const serializeDispatch = (d: Awaited<ReturnType<typeof listDispatches>>[number]) => ({
    dispatch_id: d.id,
    status: d.status,
    artifact_id: d.artifactId,
    slug: d.artifactSlug,
    title: d.artifactTitle,
    entity: d.entitySlug,
    project: d.projectSlug,
    version: d.version,
    url: artifactUrl(d.entitySlug, d.artifactSlug),
    comment_id: d.commentId,
    note: d.note,
    created_by: d.createdBy.name,
    created_at: d.createdAt,
    lease_expires_at: d.leaseExpiresAt,
    summary: d.summary,
    resolved_version: d.resolvedVersion,
    completed_at: d.completedAt,
  });

  server.registerTool('list_comments', {
    description: 'Review comments on an artifact: threads (with replies) visible on a version, latest by default. Threads from older versions carry forward; anchor_found tells whether the quoted text (or, for a region anchor, that image file) still exists in this version.',
    inputSchema: { artifact_id: artifactIdArg, version: versionArg, unresolved_only: z.boolean().optional().describe('Only threads not resolved yet'), ...pageArgs(100) },
  }, run(async (a) => {
    const [threads, pending] = await Promise.all([
      listThreads(ctx, actor, { artifactId: a.artifact_id, version: a.version, unresolvedOnly: a.unresolved_only }),
      pendingDispatchesForArtifact(ctx, actor, a.artifact_id),
    ]);
    const batch = pending.find((d) => d.commentId === null);
    const byComment = new Map(pending.filter((d) => d.commentId).map((d) => [d.commentId!, d]));
    return page(threads.map((t) => {
      const match = byComment.get(t.root.id) ?? (!t.root.resolvedAt ? batch : undefined);
      return {
        ...serializeThread(t),
        dispatch_id: match?.id ?? null,
        dispatch_status: match?.status ?? null,
      };
    }), a, 100);
  }));

  server.registerTool('add_comment', {
    description: 'Start a comment thread on an artifact (latest version by default). Optionally pin it to a quote from one of its files, or to a point/region of an image file artifact. Body is markdown.',
    inputSchema: { artifact_id: artifactIdArg, body: z.string(), version: versionArg, anchor: anchorSchema.optional() },
  }, run(async (a) => {
    const c = await addComment(ctx, actor, { artifactId: a.artifact_id, version: a.version, body: a.body, anchor: a.anchor as Anchor | undefined });
    return { comment_id: c.id };
  }));

  server.registerTool('reply_comment', {
    description: 'Reply to a comment thread (replying to a reply adds to the same thread). Body is markdown.',
    inputSchema: { comment_id: z.string(), body: z.string() },
  }, run(async (a) => {
    const c = await replyComment(ctx, actor, { commentId: a.comment_id, body: a.body });
    return { comment_id: c.id, thread_id: c.parent_id };
  }));

  server.registerTool('get_comment', {
    description: 'One comment thread (the thread of any comment id, root or reply): body, author, anchor, replies, resolved state.',
    inputSchema: { comment_id: z.string() },
  }, run(async (a) => serializeThread(await getThread(ctx, actor, a.comment_id))));

  server.registerTool('edit_comment', {
    description: 'Change the text of your own comment or reply. Body is markdown.',
    inputSchema: { comment_id: z.string(), body: z.string() },
  }, run(async (a) => {
    await editComment(ctx, actor, { commentId: a.comment_id, body: a.body });
    return { comment_id: a.comment_id, edited: true };
  }));

  server.registerTool('delete_comment', {
    description: 'Delete your own comment (owners may delete any). A thread start with replies stays as "(deleted)" so the replies keep their place.',
    inputSchema: { comment_id: z.string() },
  }, run(async (a) => {
    await deleteComment(ctx, actor, a.comment_id);
    return { comment_id: a.comment_id, deleted: true };
  }));

  server.registerTool('resolve_comment', {
    description: 'Mark a comment thread resolved (or reopen it with resolved: false). Use the thread\'s first comment id.',
    inputSchema: { comment_id: z.string(), resolved: z.boolean().default(true) },
  }, run(async (a) => {
    await setResolved(ctx, actor, { commentId: a.comment_id, resolved: a.resolved });
    return { comment_id: a.comment_id, resolved: a.resolved };
  }));

  server.registerTool('resolve_comments', {
    description: 'Resolve several comment threads at once: the given thread ids (first comments), or every open thread visible on the version (latest by default). At most 500. Use after addressing feedback in a new version.',
    inputSchema: {
      artifact_id: artifactIdArg, comment_ids: z.array(z.string()).optional().describe('Thread ids; omit for all open threads'),
      version: versionArg,
    },
  }, run(async (a) => {
    const r = await resolveThreads(ctx, actor, { artifactId: a.artifact_id, commentIds: a.comment_ids, version: a.version });
    return { artifact_id: a.artifact_id, resolved: r.resolved, count: r.resolved.length };
  }));

  server.registerTool('list_dispatches', {
    description: 'Review feedback queued by reviewers for coding agents. Defaults to pending (queued + claimed) items in FIFO order.',
    inputSchema: {
      entity: z.string().optional().describe('Filter by entity slug'),
      project: z.string().optional().describe('Filter by project slug (requires entity)'),
      artifact_id: z.string().optional().describe('Filter to one artifact'),
      status: z.enum(['pending', 'queued', 'claimed', 'done', 'canceled', 'all']).optional().describe('Queue state filter (default pending)'),
      limit: z.number().int().min(1).max(100).optional().describe('Maximum items (default 50, max 100)'),
    },
  }, run(async (a) => {
    const scope = await resolveScope(a);
    const items = await listDispatches(ctx, actor, { ...scope, artifactId: a.artifact_id, status: a.status, limit: a.limit });
    return items.map(serializeDispatch);
  }));

  server.registerTool('claim_dispatch', {
    description: 'Atomically claim a queued feedback dispatch with a timed lease and return its artifact and comment threads. Omit dispatch_id to claim the next queued item.',
    inputSchema: {
      dispatch_id: z.string().optional().describe('Specific dispatch id to claim; omit to claim the next queued item'),
      entity: z.string().optional().describe('Limit FIFO claim to one entity slug'),
      project: z.string().optional().describe('Limit FIFO claim to one project slug (requires entity)'),
      artifact_id: z.string().optional().describe('Limit FIFO claim to one artifact'),
      lease_seconds: z.number().int().min(60).max(3600).optional().describe('Lease duration in seconds (default 600, 60-3600)'),
    },
  }, run(async (a) => {
    const scope = await resolveScope(a);
    const claimed = await claimDispatch(ctx, actor, { dispatchId: a.dispatch_id, ...scope, artifactId: a.artifact_id, leaseSeconds: a.lease_seconds });
    if (!claimed) return { claimed: false, dispatch: null, threads: [] };
    return { claimed: true, dispatch: serializeDispatch(claimed.dispatch), threads: claimed.threads.map(serializeThread) };
  }));

  server.registerTool('complete_dispatch', {
    description: 'Mark a feedback dispatch completed after publishing an updated version and resolving its threads.',
    inputSchema: {
      dispatch_id: z.string(),
      summary: z.string().optional().describe('Brief note describing what changed'),
      resolved_version: z.number().int().positive().optional().describe('Artifact version number that addressed the feedback'),
    },
  }, run(async (a) => {
    const d = await completeDispatch(ctx, actor, { dispatchId: a.dispatch_id, summary: a.summary, resolvedVersion: a.resolved_version });
    return { dispatch_id: d.id, status: d.status, resolved_version: d.resolvedVersion, completed_at: d.completedAt };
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
