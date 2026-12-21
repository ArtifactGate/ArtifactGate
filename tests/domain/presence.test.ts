import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Actor, Ctx } from '@/domain/ctx';
import { createApiToken, revokeApiToken } from '@/auth/tokens';
import { publishArtifact } from '@/domain/artifacts';
import { artifactPulse } from '@/domain/activity';
import { agentPresence, artifactOfCall, notePresence, prunePresence } from '@/domain/presence';
import { NotFound } from '@/domain/errors';
import { buildMcpServer } from '@/mcp/server';
import { runGc } from '@/jobs/gc';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let artId: string;
let tokenId: string;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const u of ['m', 'v', 'stranger']) await s.user(u);
  await s.entity('e1', 'm');
  await s.member('e1', 'm');
  await s.project('p1', 'e1', 'm');
  await s.share('project', 'p1', 'm', 'owner');
  await s.share('project', 'p1', 'v', 'viewer');
  artId = (await publishArtifact(ctx, { userId: 'm' }, { entityId: 'e1', projectId: 'p1', title: 'Spec', kind: 'html', files: [{ path: 'index.html', content: '<p>x</p>', encoding: 'utf8' }] })).artifact.id;
  tokenId = (await createApiToken(ctx, { userId: 'm' }, { name: 'Claude Code (laptop)', scope: 'write' })).id;
});
afterEach(async () => cleanup());

const agent = (): Actor => ({ userId: 'm', tokenId, tokenScope: 'write' });
async function connect(actor: Actor) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(ctx, actor).connect(a);
  const c = new Client({ name: 't', version: '0' });
  await c.connect(b);
  return c;
}

describe('agent presence', () => {
  it('an MCP call by a token on an artifact shows that agent to viewers, with what it did', async () => {
    const c = await connect(agent());
    await c.callTool({ name: 'get_artifact', arguments: { artifact_id: artId } });
    let seen = await agentPresence(ctx, { userId: 'v' }, artId);
    expect(seen).toEqual([{ tokenId, agent: 'Claude Code (laptop)', owner: 'm', doing: 'reading', at: expect.any(String) }]);
    await c.callTool({ name: 'add_comment', arguments: { artifact_id: artId, body: 'looks good' } });
    seen = await agentPresence(ctx, { userId: 'v' }, artId);
    expect(seen[0].doing).toBe('commenting');
    expect((await artifactPulse(ctx, { userId: 'v' }, artId)).agents).toHaveLength(1);
    // Failed calls and calls without an artifact leave no trace.
    await c.callTool({ name: 'get_artifact', arguments: { artifact_id: 'nope' } });
    await c.callTool({ name: 'list_entities', arguments: {} });
    expect(await ctx.db.selectFrom('agent_presence').select('artifact_id').execute()).toEqual([{ artifact_id: artId }]);
  });

  it('a publish counts (artifact id from the result); session users are never shown', async () => {
    const c = await connect(agent());
    const r = await c.callTool({ name: 'publish_artifact', arguments: { entity: 'e1', title: 'New', kind: 'html', content: '<p>n</p>' } }) as { content: { text: string }[] };
    const id = JSON.parse(r.content[0].text).artifact_id;
    expect((await agentPresence(ctx, { userId: 'm' }, id))[0].doing).toBe('published');
    await notePresence(ctx, { userId: 'v' }, artId, 'get_artifact'); // no token: a person, not an agent
    expect(await agentPresence(ctx, { userId: 'm' }, artId)).toEqual([]);
  });

  it('writes at most every 15 s per agent and artifact unless the tool changes; hides after 15 min, revoked tokens, no access', async () => {
    const t0 = Date.parse('2026-11-24T10:00:00Z');
    const at = async () => (await ctx.db.selectFrom('agent_presence').select('at').executeTakeFirstOrThrow()).at;
    await notePresence(ctx, agent(), artId, 'get_artifact', t0);
    await notePresence(ctx, agent(), artId, 'get_artifact', t0 + 10_000);
    expect(await at()).toBe(new Date(t0).toISOString());
    await notePresence(ctx, agent(), artId, 'update_artifact', t0 + 11_000); // a new tool is news right away
    expect(await at()).toBe(new Date(t0 + 11_000).toISOString());
    expect(await agentPresence(ctx, { userId: 'v' }, artId, t0 + 15 * 60_000)).toHaveLength(1);
    expect(await agentPresence(ctx, { userId: 'v' }, artId, t0 + 16 * 60_000)).toEqual([]);
    await expect(agentPresence(ctx, { userId: 'stranger' }, artId, t0)).rejects.toBeInstanceOf(NotFound);
    await revokeApiToken(ctx, { userId: 'm' }, tokenId);
    expect(await agentPresence(ctx, { userId: 'v' }, artId, t0 + 12_000)).toEqual([]);
    expect(await prunePresence(ctx, t0 + 25 * 3600_000)).toBe(1);
  });

  it('GC prunes day-old presence; artifactOfCall reads args, then the result', async () => {
    await notePresence(ctx, agent(), artId, 'get_artifact', Date.now() - 2 * 86_400_000);
    await runGc(ctx);
    expect(await ctx.db.selectFrom('agent_presence').selectAll().execute()).toEqual([]);
    expect(artifactOfCall({ artifact_id: 'a1' }, '{"artifact_id":"a2"}')).toBe('a1');
    expect(artifactOfCall({}, '{"artifact_id":"a2"}')).toBe('a2');
    expect(artifactOfCall({}, '{"claimed":true,"dispatch":{"artifact_id":"a3"}}')).toBe('a3');
    expect(artifactOfCall({}, '[1,2]')).toBeNull();
    expect(artifactOfCall({}, 'not json')).toBeNull();
  });
});
