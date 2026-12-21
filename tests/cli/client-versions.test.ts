import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { clientVersions } from '@/content/downloads';
import { buildMcpServer } from '@/mcp/server';
import { isNewer, main, VERSION } from '../../cli/ag.mjs';
import { testCtx } from '../helpers/seed';

/**
 * People keep downloaded copies of these two files; the version is how they learn a newer one exists. Each file's
 * content is pinned to its version here: change the file → bump its version (YYYY-MM-DD, or YYYY-MM-DD.2 for a second
 * change that day) → put the new version and the sha256 this test prints into PINS.
 */
const PINS = {
  'cli/ag.mjs': { version: '2026-12-20', sha256: '715fbef77515d03e2be1b06a8a5145e78b88f32eaca931f6b433c30d3333a7dc' },
  'skills/artifactgate/SKILL.md': { version: '2026-12-18', sha256: '1b31a413c2aefa29af47289fc759f87f84ed5535e97e0609f55f92f9d3700d99' },
};

describe('client file versions', () => {
  it('every change to ag.mjs or SKILL.md comes with a version bump', async () => {
    const found = await clientVersions();
    const versionOf = { 'cli/ag.mjs': found.ag, 'skills/artifactgate/SKILL.md': found.skill };
    for (const [file, pin] of Object.entries(PINS)) {
      const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')).digest('hex');
      const version = versionOf[file as keyof typeof versionOf];
      expect(version, `${file}: no version found`).toMatch(/^\d{4}-\d{2}-\d{2}(\.\d+)?$/);
      if (sha256 === pin.sha256) {
        expect(version, `${file}: pinned content but another version`).toBe(pin.version);
        continue;
      }
      const hint = isNewer(version, pin.version)
        ? `put { version: '${version}', sha256: '${sha256}' } into PINS`
        : `the file changed: bump its version past ${pin.version}, then pin the new sha256`;
      expect.fail(`${file} changed (sha256 ${sha256}): ${hint}`);
    }
    expect(found.ag).toBe(VERSION);
  });

  it('isNewer compares dates and same-day suffixes numerically', () => {
    expect(isNewer('2026-11-25', '2026-11-24')).toBe(true);
    expect(isNewer('2026-11-24.2', '2026-11-24')).toBe(true);
    expect(isNewer('2026-11-24.10', '2026-11-24.9')).toBe(true);
    expect(isNewer('2026-11-24', '2026-11-24')).toBe(false);
    expect(isNewer('2026-11-23', '2026-11-24')).toBe(false);
    expect(isNewer(null, '2026-11-24')).toBe(false);
  });

  it('capabilities, ag version and ag doctor report the latest versions', async () => {
    const { ctx, cleanup } = await testCtx();
    try {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await buildMcpServer(ctx, { userId: 'system' }).connect(a);
      const client = new Client({ name: 'test', version: '0' });
      await client.connect(b);
      const caps = JSON.parse(((await client.callTool({ name: 'capabilities', arguments: {} })) as { content: { text: string }[] }).content[0].text);
      expect(caps.clients).toEqual({
        ag: { version: VERSION, download: 'http://localhost:3000/downloads/ag.mjs' },
        skill: { version: PINS['skills/artifactgate/SKILL.md'].version, download: 'http://localhost:3000/downloads/SKILL.md', package: 'http://localhost:3000/downloads/artifactgate.skill' },
      });

      // A fake server answering with a newer ag: `ag version` and `ag doctor` say so.
      const fakeServer = (agVersion: string) => async (url: string) => {
        if (url.endsWith('/healthz')) return new Response('ok');
        const text = JSON.stringify({ clients: { ag: { version: agVersion, download: 'https://ag.example/downloads/ag.mjs' } } });
        return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } });
      };
      const run = async (args: string[], fetch: unknown) => {
        let out = '';
        const code = await main(args, { fetch, env: { AG_URL: 'https://ag.example', AG_TOKEN: 'ag_x' }, stdout: (s: string) => { out += s; }, stderr: () => {}, readConfig: async () => ({}) } as never);
        return { code, json: JSON.parse(out) };
      };
      expect(await run(['version'], fakeServer('2099-01-01'))).toEqual({ code: 0, json: { version: VERSION, latest: '2099-01-01', update_available: true, download: 'https://ag.example/downloads/ag.mjs' } });
      expect((await run(['version'], fakeServer(VERSION))).json.update_available).toBe(false);
      const doctor = await run(['doctor'], fakeServer('2099-01-01'));
      expect(doctor.code).toBe(1);
      expect(doctor.json.checks).toContainEqual({ check: 'ag', ok: false, detail: `ag ${VERSION} is older than 2099-01-01: download https://ag.example/downloads/ag.mjs` });
      // Offline: still says which version this is.
      const offline = await run(['version'], async () => { throw new TypeError('fetch failed'); });
      expect(offline).toMatchObject({ code: 0, json: { version: VERSION, latest: null } });
    } finally {
      await cleanup();
    }
  }, 30_000); // a fresh migrated database: slow on MySQL/MariaDB when CI runs several workflows at once
});
