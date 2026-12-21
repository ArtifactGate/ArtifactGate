import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import type { Ctx } from '@/domain/ctx';
import { buildMcpServer } from '@/mcp/server';
import { SKILL_URI, SKILLS_EXTENSION } from '@/mcp/skills';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  await seed(ctx.db).user('m');
});
afterEach(async () => cleanup());

async function connect() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(ctx, { userId: 'm' }).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}

const Entry = z.object({
  uri: z.string(),
  frontmatter: z.record(z.string(), z.unknown()),
  resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })),
});
const listSkills = (c: Client, params: Record<string, unknown> = {}) => c.request({ method: 'skills/list', params }, z.object({ skills: z.array(Entry), nextCursor: z.string().optional() }));
const getSkill = (c: Client, uri: unknown) => c.request({ method: 'skills/get', params: { uri } }, z.object({ skill: Entry }));

const SOURCES: Record<string, string> = { 'skill://artifactgate/SKILL.md': 'skills/artifactgate/SKILL.md', 'skill://artifactgate/scripts/ag.mjs': 'cli/ag.mjs' };
const sha = (b: Uint8Array) => `sha256:${createHash('sha256').update(b).digest('hex')}`;

describe('MCP Skills extension (SEP-2640)', () => {
  it('declares the extension next to resources', async () => {
    const caps = (await connect()).getServerCapabilities();
    expect(caps?.extensions?.[SKILLS_EXTENSION]).toEqual({});
    expect(caps?.resources).toBeDefined();
  });

  it('lists the skill: front matter as JSON, every file with its digest and size, one page', async () => {
    const res = await listSkills(await connect());
    expect(res.nextCursor).toBeUndefined();
    expect(res.skills).toHaveLength(1);
    const [skill] = res.skills;
    expect(skill.uri).toBe(SKILL_URI);
    const md = fs.readFileSync('skills/artifactgate/SKILL.md', 'utf8');
    expect(skill.frontmatter).toEqual(parseYaml(/^---\n([\s\S]*?)\n---\n/.exec(md)![1]));
    expect(skill.frontmatter).toMatchObject({ name: 'artifactgate', description: expect.any(String) });
    expect(skill.resources).toEqual(Object.entries(SOURCES).map(([uri, file]) => {
      const bytes = fs.readFileSync(file);
      return { uri, digest: sha(bytes), size: bytes.byteLength };
    }));
  });

  it('skills/get answers the same entry; anything else is -32602', async () => {
    const c = await connect();
    expect((await getSkill(c, SKILL_URI)).skill).toEqual((await listSkills(c)).skills[0]);
    for (const uri of ['skill://artifactgate', 'skill://other/SKILL.md', 'skill://artifactgate/scripts/ag.mjs', undefined, 42]) {
      await expect(getSkill(c, uri)).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    }
    await expect(listSkills(c, { cursor: 'x' })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
  });

  it('serves each listed file through resources/read, matching its digest and size', async () => {
    const c = await connect();
    const [skill] = (await listSkills(c)).skills;
    expect((await c.listResources()).resources.map((r) => r.uri).sort()).toEqual(skill.resources.map((r) => r.uri).sort());
    for (const r of skill.resources) {
      const [content] = (await c.readResource({ uri: r.uri })).contents;
      expect('text' in content).toBe(true);
      const bytes = Buffer.from('text' in content ? content.text : '', 'utf8');
      expect({ digest: sha(bytes), size: bytes.byteLength }).toEqual({ digest: r.digest, size: r.size });
    }
    expect((await c.readResource({ uri: SKILL_URI })).contents[0].mimeType).toBe('text/markdown');
    await expect(c.readResource({ uri: 'skill://artifactgate/../../package.json' })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    await expect(c.readResource({ uri: 'skill://artifactgate/scripts' })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
  });
});
