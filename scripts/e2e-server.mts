/**
 * Server for the Playwright smoke test (`pnpm e2e`): a stub OIDC provider, a fresh SQLite instance with an admin,
 * an entity and an API token, then the server **as the image runs it**: `.next/standalone/server.js` with the same
 * extra files the Dockerfile copies in (run `pnpm build` first). Writes the token to e2e/.state.json. Dev/CI only.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startStubIdp } from '../tests/helpers/stub-idp';

const APP_PORT = 3100; // also in playwright.config.ts
const IDP_PORT = 4100;
const EMAIL = 'e2e@example.com';
const ROOT = path.join(import.meta.dirname, '..');
// A fixed, gitignored folder wiped at every start: nothing piles up when the server is killed.
const dir = path.join(ROOT, '.e2e-data');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

// What the Dockerfile adds next to the standalone server (static assets, guides, downloads, mermaid bundle).
const standalone = path.join(ROOT, '.next', 'standalone');
if (!fs.existsSync(path.join(standalone, 'server.js'))) throw new Error('no .next/standalone/server.js: run pnpm build first');
for (const [from, to] of [['.next/static', '.next/static'], ['public', 'public'], ['docs/user', 'docs/user'], ['docs/admin', 'docs/admin'],
  ['cli/ag.mjs', 'cli/ag.mjs'], ['skills/artifactgate', 'skills/artifactgate'], ['node_modules/mermaid/dist/mermaid.min.js', 'node_modules/mermaid/dist/mermaid.min.js']]) {
  fs.rmSync(path.join(standalone, to), { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, from), path.join(standalone, to), { recursive: true });
}

const idp = await startStubIdp({ port: IDP_PORT, email: EMAIL });
Object.assign(process.env, {
  APP_URL: `http://localhost:${APP_PORT}`, CONTENT_DOMAIN: 'content.localhost', APP_SECRET: crypto.randomBytes(32).toString('hex'),
  DB_DIALECT: 'sqlite', DATABASE_URL: `file:${path.join(dir, 'e2e.db')}`, STORAGE_PATH: path.join(dir, 'blobs'),
  OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: 'e2e', OIDC_CLIENT_SECRET: 'e2e-secret', OIDC_NAME: 'Stub', LOG_LEVEL: 'warn',
});

// Seed through the admin CLI (same code paths as `pnpm admin`), then let go of the database before the server opens it.
const { run } = await import('./admin.mts');
const { getCtx } = await import('@/runtime');
const ctx = await getCtx();
let token = '';
const io = { log: (s: string) => { const m = /\b(ag_[A-Za-z0-9_-]{43})\b/.exec(s); if (m) token = m[1]; } };
for (const args of [['create-admin', '--email', EMAIL], ['create-entity', '--slug', 'acme', '--name', 'Acme', '--admin-email', EMAIL], ['create-token', '--email', EMAIL, '--name', 'e2e']]) {
  if ((await run(args, ctx, io)) !== 0) throw new Error(`seeding failed: ${args.join(' ')}`);
}
await ctx.db.destroy();
fs.writeFileSync(path.join(import.meta.dirname, '..', 'e2e', '.state.json'), JSON.stringify({ appUrl: process.env.APP_URL, token, email: EMAIL }));

const server = spawn(process.execPath, [path.join(standalone, 'server.js')], { stdio: 'inherit', env: { ...process.env, PORT: String(APP_PORT), HOSTNAME: '0.0.0.0' } });
const stop = () => { server.kill('SIGTERM'); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
server.on('exit', async (code) => {
  await idp.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(code ?? 0);
});
