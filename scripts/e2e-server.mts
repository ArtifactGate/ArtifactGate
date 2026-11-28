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
/**
 * The image's app files are root-owned and the Helm chart mounts the root filesystem read-only (only /data and /tmp
 * are writable): the server runs on a read-only tree here too, so a runtime write into it shows up as EACCES.
 * Write access comes back when the server exits (and at the next start), so `pnpm build` can replace the tree.
 */
function setWritable(p: string, writable: boolean): void {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    if (writable) fs.chmodSync(p, st.mode | 0o200); // before its entries: a read-only folder can't be listed into changes
    for (const e of fs.readdirSync(p)) setWritable(path.join(p, e), writable);
  }
  fs.chmodSync(p, writable ? st.mode | 0o200 : st.mode & ~0o222);
}
setWritable(standalone, true);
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
  PASSWORD_PEPPER: crypto.randomBytes(32).toString('hex'), BCRYPT_ROUNDS: '4',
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
// A second user with a password and two-factor on (for the 2FA sign-in test): the seed goes to the state file.
const MFA_EMAIL = 'mfa@example.com';
const MFA_PASSWORD = 'e2e two factor pass 7';
const { ensureUser } = await import('@/domain/users');
const { SYSTEM } = await import('@/domain/ctx');
const { hashWithCheckedPepper } = await import('@/auth/pepper-check');
const { beginTwoFactor, confirmTwoFactor } = await import('@/auth/two-factor');
const { hotp, stepAt } = await import('@/auth/totp');
const { decryptSecret } = await import('@/crypto');
const mfaUser = await ensureUser(ctx, SYSTEM, { email: MFA_EMAIL, name: 'MFA User' });
await ctx.db.insertInto('password_credentials').values({ user_id: mfaUser.id, ...(await hashWithCheckedPepper(ctx, MFA_PASSWORD)), updated_at: new Date().toISOString() }).execute();
await beginTwoFactor(ctx, { userId: mfaUser.id }, { password: MFA_PASSWORD });
const seedEnc = (await ctx.db.selectFrom('totp_credentials').select('secret_enc').where('user_id', '=', mfaUser.id).executeTakeFirstOrThrow()).secret_enc;
const mfaSeed = decryptSecret(process.env.APP_SECRET!, seedEnc, 'totp-seed');
await confirmTwoFactor(ctx, { userId: mfaUser.id }, { password: MFA_PASSWORD, code: hotp(Buffer.from(mfaSeed, 'base64'), stepAt(Date.now()) - 1) });
await ctx.db.destroy();
fs.writeFileSync(path.join(import.meta.dirname, '..', 'e2e', '.state.json'), JSON.stringify({ appUrl: process.env.APP_URL, token, email: EMAIL, mfa: { email: MFA_EMAIL, password: MFA_PASSWORD, seed: mfaSeed } }));

setWritable(standalone, false);
// Any write the read-only tree refuses fails the run (e2e/global-teardown.ts): Next only logs it and carries on.
const writeErrors = path.join(ROOT, 'e2e', '.write-errors.log');
fs.rmSync(writeErrors, { force: true });
const server = spawn(process.execPath, [path.join(standalone, 'server.js')], { stdio: ['inherit', 'pipe', 'pipe'], env: { ...process.env, PORT: String(APP_PORT), HOSTNAME: '0.0.0.0', NEXT_MANUAL_SIG_HANDLE: 'true' } }); // as the image runs it
const stop = () => { server.kill('SIGTERM'); };
for (const [from, to] of [[server.stdout, process.stdout], [server.stderr, process.stderr]] as const) {
  from.on('data', (chunk: Buffer) => {
    to.write(chunk);
    for (const line of chunk.toString().split('\n')) if (/\b(EACCES|EROFS)\b/.test(line)) fs.appendFileSync(writeErrors, `${line}\n`);
  });
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
server.on('exit', async (code) => {
  setWritable(standalone, true);
  await idp.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(code ?? 0);
});
