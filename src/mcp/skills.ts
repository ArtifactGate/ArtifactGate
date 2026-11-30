import { createHash } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { SKILL_FILES, SKILL_NAME, skillFiles } from '@/content/downloads';

/**
 * The MCP Skills extension (SEP-2640, `io.modelcontextprotocol/skills`, spec still Beta): the agent skill served from
 * /mcp, so a client that supports it loads the skill at the server's own version. Hand-written on SDK 1.x; move to the
 * SDK v2 `ext/skills` only once the extension and that API are stable (docs/backlog.md).
 *
 * One skill at `skill://artifactgate/`, the same files as the `.skill` package. We speak protocol 2025-11-25, so the
 * replies carry no 2026-07-28 caching fields (`ttlMs`, `cacheScope`, `resultType`).
 */
export const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills';
const ROOT = `skill://${SKILL_NAME}`;
export const SKILL_URI = `${ROOT}/SKILL.md`;

type SkillEntry = {
  uri: string;
  frontmatter: Record<string, unknown>;
  resources: { uri: string; digest: string; size: number }[];
};

/** The skills/list + skills/get entry: front matter as JSON, every file with its sha256 digest and size. Built once. */
let entry: Promise<SkillEntry> | undefined;
export function skillEntry(): Promise<SkillEntry> {
  entry ??= skillFiles().then((files) => {
    const md = Buffer.from(files.find((f) => f.path === 'SKILL.md')!.bytes).toString('utf8');
    const yaml = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(md)?.[1];
    const frontmatter: unknown = yaml === undefined ? null : parseYaml(yaml);
    if (!frontmatter || typeof frontmatter !== 'object' || !('name' in frontmatter) || !('description' in frontmatter) || frontmatter.name !== SKILL_NAME) {
      throw new Error(`SKILL.md front matter must carry name "${SKILL_NAME}" and a description`);
    }
    return {
      uri: SKILL_URI,
      frontmatter: frontmatter as Record<string, unknown>,
      resources: files.map((f) => ({ uri: `${ROOT}/${f.path}`, digest: `sha256:${createHash('sha256').update(f.bytes).digest('hex')}`, size: f.bytes.byteLength })),
    };
  }).catch((e) => { entry = undefined; throw e; });
  return entry;
}

// Params are checked by hand: a schema failure would surface as an internal error, the spec wants -32602.
const ListSkills = z.object({ method: z.literal('skills/list'), params: z.object({ cursor: z.unknown().optional() }).loose().optional() });
const GetSkill = z.object({ method: z.literal('skills/get'), params: z.object({ uri: z.unknown().optional() }).loose().optional() });

/** Declares the extension and serves the skill's files as resources plus skills/list and skills/get. Before connect(). */
export function attachSkills(server: McpServer): void {
  for (const f of SKILL_FILES) {
    const uri = `${ROOT}/${f.path}`;
    server.registerResource(`${SKILL_NAME}/${f.path}`, uri, { mimeType: f.mimeType, description: `ArtifactGate agent skill: ${f.path}` }, async () => {
      const file = (await skillFiles()).find((x) => x.path === f.path)!;
      return { contents: [{ uri, mimeType: f.mimeType, text: Buffer.from(file.bytes).toString('utf8') }] };
    });
  }
  server.server.registerCapabilities({ extensions: { [SKILLS_EXTENSION]: {} } });
  server.server.setRequestHandler(ListSkills, async (req) => {
    // One skill, one page: we never hand out a cursor, so any cursor is invalid.
    if (req.params?.cursor !== undefined) throw new McpError(ErrorCode.InvalidParams, 'Invalid cursor');
    return { skills: [await skillEntry()] };
  });
  server.server.setRequestHandler(GetSkill, async (req) => {
    const uri = req.params?.uri;
    if (uri !== SKILL_URI) throw new McpError(ErrorCode.InvalidParams, `No skill is served at ${typeof uri === 'string' ? uri : 'that uri'}`);
    return { skill: await skillEntry() };
  });
}
