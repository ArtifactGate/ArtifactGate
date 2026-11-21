/**
 * Server for the Playwright smoke test (`pnpm e2e`): a stub OIDC provider, a fresh SQLite instance with an admin,
 * an entity and an API token, then the production server (`next start`; run `pnpm build` first).
 * Writes the token and URLs to e2e/.state.json for the tests. Dev/CI only.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStubIdp } from '../tests/helpers/stub-idp';

const APP_PORT = Number(process.env.E2E_PORT ?? 3100);
const IDP_PORT = Number(process.env.E2E_IDP_PORT ?? 4100);
const EMAIL = 'e2e@example.com';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-e2e-'));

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

const next = spawn(process.execPath, [path.join('node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-p', String(APP_PORT)], { stdio: 'inherit', env: process.env });
const stop = async () => { next.kill('SIGTERM'); await idp.close(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
next.on('exit', (code) => { void idp.close(); process.exit(code ?? 1); });
