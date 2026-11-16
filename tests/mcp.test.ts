import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Ctx, Actor } from '@/domain/ctx';
import { buildMcpServer } from '@/mcp/server';
import { handleMcp } from '@/mcp/http';
import { createApiToken } from '@/auth/tokens';
import { seed, testCtx } from './helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.user('stranger');
  await s.entity('acme', 'm');
  await s.member('acme', 'm');
});
afterEach(async () => cleanup());

async function connect(actor: Actor) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer(ctx, actor).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}

type Res = { isError?: boolean; structuredContent?: unknown; content: { type: string; text: string }[] };
const call = async (c: Client, name: string, args: object) => (await c.callTool({ name, arguments: args as Record<string, unknown> })) as Res;
const json = (r: Res) => JSON.parse(r.content[0].text);

describe('mcp tools', () => {
  it('lists the fixed tool set', async () => {
    const c = await connect({ userId: 'm' });
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['get_artifact', 'list_artifacts', 'list_entities', 'list_projects', 'publish_artifact', 'read_artifact_file', 'update_artifact']);
  });

  it('publish then get roundtrip (auto-creates project)', async () => {
    const c = await connect({ userId: 'm' });
    const pub = await call(c, 'publish_artifact', { entity: 'acme', project: 'roadmap', title: 'Q4 Plan', kind: 'html', content: '<h1>Q4</h1>' });
    expect(pub.isError).toBeFalsy();
    const out = json(pub);
    expect(out).toMatchObject({ version: 1, entity: 'acme', project: 'roadmap' });
    expect(out.url).toBe(`http://localhost:3000/a/${out.artifact_id}`);

    const got = json(await call(c, 'get_artifact', { artifact_id: out.artifact_id }));
    expect(got.title).toBe('Q4 Plan');
    expect(got.entry_text).toBe('<h1>Q4</h1>');
    expect(json(await call(c, 'list_projects', { entity: 'acme' })).map((p: { slug: string }) => p.slug)).toEqual(['roadmap']);
    expect(json(await call(c, 'list_entities', {})).map((e: { slug: string }) => e.slug)).toEqual(['acme']);
    expect(json(await call(c, 'list_artifacts', { entity: 'acme', project: 'roadmap' }))).toHaveLength(1);
  });

  it('update returns version 2; read_artifact_file reads old version', async () => {
    const c = await connect({ userId: 'm' });
    const { artifact_id } = json(await call(c, 'publish_artifact', { entity: 'acme', title: 'Notes', kind: 'markdown', content: '# one' }));
    const upd = json(await call(c, 'update_artifact', { artifact_id, content: '# two', message: 'edit' }));
    expect(upd.version).toBe(2);
    const old = json(await call(c, 'read_artifact_file', { artifact_id, version: 1, path: 'index.md' }));
    expect(old).toMatchObject({ encoding: 'utf8', content: '# one' });
  });

  it('content and files both given → error', async () => {
    const c = await connect({ userId: 'm' });
    const r = await call(c, 'publish_artifact', { entity: 'acme', title: 'x', kind: 'html', content: 'a', files: [{ path: 'index.html', content: 'b' }] });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/exactly one of content or files/);
  });

  it('read-scope token publish → Forbidden error', async () => {
    const c = await connect({ userId: 'm', tokenId: 't', tokenScope: 'read' });
    const r = await call(c, 'publish_artifact', { entity: 'acme', title: 'x', kind: 'html', content: 'a' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^forbidden:/);
  });

  it('stranger sees no entity (not_found, no leak)', async () => {
    const c = await connect({ userId: 'stranger' });
    const r = await call(c, 'list_projects', { entity: 'acme' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe('not_found: entity not found');
  });
});

describe('mcp http', () => {
  it('no bearer → 401 with WWW-Authenticate', async () => {
    const res = await handleMcp(ctx, new Request('http://localhost:3000/mcp', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
  });

  it('valid bearer → initialize succeeds', async () => {
    const { token } = await createApiToken(ctx, { userId: 'm' }, { name: 't', scope: 'write' });
    const res = await handleMcp(ctx, new Request('http://localhost:3000/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
    }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('artifactgate');
  });
});
