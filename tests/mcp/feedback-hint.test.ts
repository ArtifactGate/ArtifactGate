import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Actor, Ctx } from '@/domain/ctx';
import { createApiToken } from '@/auth/tokens';
import { publishArtifact } from '@/domain/artifacts';
import { addComment } from '@/domain/comments';
import { claimableFeedback, enqueueDispatch } from '@/domain/dispatch';
import { buildMcpServer, feedbackHint, forgetFeedbackHints } from '@/mcp/server';
import { handleMcp } from '@/mcp/http';
import { main } from '../../cli/ag.mjs';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let artId: string;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  for (const id of ['owner', 'editor', 'commenter', 'viewer']) await s.user(id);
  await s.entity('e1', 'owner');
  await s.project('p1', 'e1', 'owner');
  for (const [u, r] of [['owner', 'owner'], ['editor', 'editor'], ['commenter', 'commenter'], ['viewer', 'viewer']] as const) await s.share('project', 'p1', u, r);
  artId = (await publishArtifact(ctx, { userId: 'owner' }, { entityId: 'e1', projectId: 'p1', title: 'Spec', kind: 'html', files: [{ path: 'index.html', content: '<p>hello</p>', encoding: 'utf8' }] })).artifact.id;
});
afterEach(async () => { forgetFeedbackHints(ctx); await cleanup(); });

const queue = async (body = 'fix this') => {
  const c = await addComment(ctx, { userId: 'commenter' }, { artifactId: artId, body });
  return enqueueDispatch(ctx, { userId: 'commenter' }, { artifactId: artId, commentId: c.id, now: Date.now() - 2 * 3_600_000 });
};
async function connect(actor: Actor) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(ctx, actor).connect(a);
  const c = new Client({ name: 't', version: '0' });
  await c.connect(b);
  return c;
}
type Res = { isError?: boolean; content: { type: string; text: string }[] };
const call = async (c: Client, name: string, args: object) => (await c.callTool({ name, arguments: args as Record<string, unknown> })) as Res;

describe('queued feedback in tool replies', () => {
  it('claimableFeedback counts what this actor could claim: editor+ with a write token', async () => {
    await queue();
    await queue('another');
    expect(await claimableFeedback(ctx, { userId: 'editor' })).toMatchObject({ count: 2, more: false });
    expect(await claimableFeedback(ctx, { userId: 'owner' })).toMatchObject({ count: 2 });
    expect((await claimableFeedback(ctx, { userId: 'commenter' })).count).toBe(0); // can queue, can't claim
    expect((await claimableFeedback(ctx, { userId: 'viewer' })).count).toBe(0);
    expect((await claimableFeedback(ctx, { userId: 'editor', tokenId: 't', tokenScope: 'read' })).count).toBe(0);
  });

  it('every successful reply carries a second text block; dispatch tools, errors and empty queues do not', async () => {
    const editor = await connect({ userId: 'editor', tokenId: 't', tokenScope: 'write' });
    expect((await call(editor, 'list_entities', {})).content).toHaveLength(1); // nothing queued
    forgetFeedbackHints(ctx);
    await queue();
    const r = await call(editor, 'get_artifact', { artifact_id: artId });
    expect(r.content).toHaveLength(2);
    expect(JSON.parse(r.content[0].text).artifact_id).toBe(artId); // the result is untouched
    expect(r.content[1].text).toBe('Review feedback: 1 item queued for agents (oldest queued 2 h ago). Claim with claim_dispatch (ag claim), or see list_dispatches (ag inbox).');
    expect((await call(editor, 'list_dispatches', {})).content).toHaveLength(1);
    expect((await call(editor, 'get_artifact', { artifact_id: 'nope' })).content).toHaveLength(1); // errors stay as they are
    const viewer = await connect({ userId: 'viewer', tokenId: 'v', tokenScope: 'write' });
    expect((await call(viewer, 'get_artifact', { artifact_id: artId })).content).toHaveLength(1);
  });

  it('looks the queue up at most once per user every 30 s', async () => {
    const editor = { userId: 'editor' };
    expect(await feedbackHint(ctx, editor, 1_000_000)).toBeNull();
    await queue();
    expect(await feedbackHint(ctx, editor, 1_000_000 + 29_000)).toBeNull(); // cached
    expect(await feedbackHint(ctx, editor, 1_000_000 + 31_000)).toMatch(/^Review feedback: 1 item queued/);
  });

  it('ag prints the hint on stderr (once), keeping stdout the plain JSON result', async () => {
    await queue();
    const { token } = await createApiToken(ctx, { userId: 'editor' }, { name: 't', scope: 'write' });
    let out = '';
    let err = '';
    const io = { fetch: (url: string, init: RequestInit) => handleMcp(ctx, new Request(url, init)), env: { AG_URL: 'http://localhost:3000', AG_TOKEN: token },
      stdout: (s: string) => { out += s; }, stderr: (s: string) => { err += s; }, readConfig: async () => ({}) };
    expect(await main(['get', artId], io as never)).toBe(0);
    expect(JSON.parse(out).artifact_id).toBe(artId);
    expect(err).toMatch(/^ag: Review feedback: 1 item queued for agents/);
    expect(err.match(/Review feedback/g)).toHaveLength(1);
  });
});
