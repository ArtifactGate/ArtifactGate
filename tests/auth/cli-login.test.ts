import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '@/domain/ctx';
import { handleMcp } from '@/mcp/http';
import { approveCliLogin, cliCallbackUrl, cliConfirmCode, exchangeCliLogin, parseCliLoginParams } from '@/auth/cli-login';
import { runGc } from '@/jobs/gc';
import { authenticateBearer, setTokenPermission } from '@/auth/tokens';
import { Forbidden, InvalidInput } from '@/domain/errors';
import { main } from '../../cli/ag.mjs';
import { seed, testCtx } from '../helpers/seed';

let ctx: Ctx;
let cleanup: () => Promise<void>;
let dir: string;
beforeEach(async () => {
  ({ ctx, cleanup } = await testCtx());
  const s = seed(ctx.db);
  await s.user('m');
  await s.user('root', { admin: true });
  await s.entity('acme', 'm');
  await s.member('acme', 'm');
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-login-'));
});
afterEach(async () => {
  await cleanup();
  await fs.rm(dir, { recursive: true, force: true });
});

const pkce = () => {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
};

describe('cli login codes', () => {
  it('a code + its verifier buys one token; wrong verifier, reuse and expiry fail', async () => {
    const { verifier, challenge } = pkce();
    const code = await approveCliLogin(ctx, { userId: 'm' }, { challenge, name: 'laptop', scope: 'read' });
    await expect(exchangeCliLogin(ctx, { code, verifier: pkce().verifier })).rejects.toBeInstanceOf(InvalidInput);
    await expect(exchangeCliLogin(ctx, { code, verifier })).rejects.toBeInstanceOf(InvalidInput); // burned by the wrong try

    const p2 = pkce();
    const code2 = await approveCliLogin(ctx, { userId: 'm' }, { challenge: p2.challenge, name: 'laptop\u0007', scope: 'read' });
    const r = await exchangeCliLogin(ctx, { code: code2, verifier: p2.verifier });
    expect(r).toMatchObject({ name: 'ag CLI (laptop)', scope: 'read' });
    expect(Date.parse(r.expiresAt) - Date.now()).toBeGreaterThan(89 * 86_400_000);
    expect(await authenticateBearer(ctx, `Bearer ${r.token}`)).toMatchObject({ userId: 'm', tokenScope: 'read' });
    await expect(exchangeCliLogin(ctx, { code: code2, verifier: p2.verifier })).rejects.toBeInstanceOf(InvalidInput);

    const p3 = pkce();
    const code3 = await approveCliLogin(ctx, { userId: 'm' }, { challenge: p3.challenge, name: '', scope: 'write' });
    await ctx.db.updateTable('cli_logins').set({ expires_at: new Date(Date.now() - 1000).toISOString() }).execute();
    await expect(exchangeCliLogin(ctx, { code: code3, verifier: p3.verifier })).rejects.toBeInstanceOf(InvalidInput);
    for (const bad of [{ code: 1, verifier: 'x' }, { code: 'x'.repeat(43), verifier: 'short' }]) await expect(exchangeCliLogin(ctx, bad)).rejects.toBeInstanceOf(InvalidInput);
  });

  it('needs a signed-in user allowed to hold tokens, at approval and again at exchange', async () => {
    const { verifier, challenge } = pkce();
    await expect(approveCliLogin(ctx, { userId: 'm', tokenId: 't', tokenScope: 'write' }, { challenge, name: '', scope: 'write' })).rejects.toBeInstanceOf(Forbidden);
    await expect(approveCliLogin(ctx, { userId: 'm' }, { challenge: 'short', name: '', scope: 'write' })).rejects.toBeInstanceOf(InvalidInput);
    const code = await approveCliLogin(ctx, { userId: 'm' }, { challenge, name: '', scope: 'write' });
    await setTokenPermission(ctx, { userId: 'root' }, 'm', false);
    await expect(exchangeCliLogin(ctx, { code, verifier })).rejects.toBeInstanceOf(InvalidInput);
    await expect(approveCliLogin(ctx, { userId: 'm' }, { challenge, name: '', scope: 'write' })).rejects.toBeInstanceOf(Forbidden);
  });

  it('gc drops codes a day after they expired', async () => {
    await approveCliLogin(ctx, { userId: 'm' }, { challenge: pkce().challenge, name: '', scope: 'read' });
    await runGc(ctx, Date.now() + 2 * 86_400_000);
    expect(await ctx.db.selectFrom('cli_logins').selectAll().execute()).toEqual([]);
  });

  it('login links: loopback port, state and challenge are checked; the callback is always 127.0.0.1', () => {
    const { challenge } = pkce();
    const ok = { port: '51234', state: 'abcdefghijklmnop', challenge, name: 'box' };
    expect(parseCliLoginParams(ok)).toEqual({ port: 51234, state: 'abcdefghijklmnop', challenge, name: 'box', scope: 'write' }); // no scope = write (older ag)
    expect(parseCliLoginParams({ ...ok, scope: 'read' })?.scope).toBe('read');
    for (const bad of [{ ...ok, port: '80' }, { ...ok, port: '70000' }, { ...ok, state: 'x' }, { ...ok, state: 'a b'.repeat(8) }, { ...ok, challenge: 'x' }]) expect(parseCliLoginParams(bad)).toBeNull();
    expect(cliCallbackUrl(parseCliLoginParams(ok)!, { code: 'c' })).toBe('http://127.0.0.1:51234/callback?state=abcdefghijklmnop&code=c');
  });
});

// ── the CLI side, with a fake browser that approves through the domain and follows the loopback redirect ──

type Io = Parameters<typeof main>[1];
async function ag(args: string[], { env: extraEnv, ...io }: Partial<NonNullable<Io>> & { env?: Record<string, string> } = {}) {
  let out = '';
  let err = '';
  const fetchRouter = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.pathname === '/api/cli/token') {
      const body = JSON.parse(String(init?.body));
      try {
        return Response.json(await exchangeCliLogin(ctx, body));
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 400 });
      }
    }
    if (u.pathname === '/healthz') return new Response('ok');
    return handleMcp(ctx, new Request(url, init));
  };
  const code: number = await main(args, {
    fetch: fetchRouter,
    env: { XDG_CONFIG_HOME: path.join(dir, 'cfg'), HOME: path.join(dir, 'home'), ...extraEnv },
    stdout: (s: string) => { out += s; },
    stderr: (s: string) => { err += s; },
    hostname: 'testbox',
    ...io,
  } as never);
  return { code, out, err, json: () => JSON.parse(out) };
}
const browser = (decision: 'approve' | 'deny' = 'approve', user = 'm') => (link: string) => {
  void (async () => {
    const p = parseCliLoginParams(Object.fromEntries(new URL(link).searchParams))!;
    const target = decision === 'approve'
      ? cliCallbackUrl(p, { code: await approveCliLogin(ctx, { userId: user }, { challenge: p.challenge, name: p.name, scope: 'write', requested: p.scope }) })
      : cliCallbackUrl(p, { error: 'access_denied' });
    await fetch(target);
  })();
};
const cfgFile = () => path.join(dir, 'cfg', 'artifactgate', 'config.json');

describe('ag login / profiles / logout', () => {
  it('signs in through the browser, saves a private profile, and later commands use it', async () => {
    const r = await ag(['login', '--url', 'http://localhost:3000/'], { openBrowser: browser() } as never);
    expect(r.err).toMatch(/\/cli\/login\?port=\d+&state=/);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ profile: 'default', url: 'http://localhost:3000', default: true, token_name: 'ag CLI (testbox)', scope: 'write', stored: cfgFile() });
    expect((await fs.stat(cfgFile())).mode & 0o777).toBe(0o600);
    expect((await ag(['entities'])).json()).toEqual(expect.arrayContaining([expect.objectContaining({ slug: 'acme' })]));

    // A second profile; the first stays the default. profiles never prints tokens.
    expect((await ag(['login', '--url', 'http://127.0.0.1:3000', '--profile', 'work'], { openBrowser: browser() } as never)).code).toBe(0);
    const list = await ag(['profiles']);
    expect(list.json()).toEqual([
      { name: 'default', url: 'http://localhost:3000', default: true, storage: 'file' },
      { name: 'work', url: 'http://127.0.0.1:3000', default: false, storage: 'file' },
    ]);
    expect(list.out).not.toMatch(/ag_/);
    expect((await ag(['entities', '--profile', 'nope'])).err).toMatch(/no profile "nope"/);

    expect((await ag(['logout'])).json()).toMatchObject({ removed: 'default', default: 'work' });
    expect((await ag(['entities'])).code).toBe(0); // now through "work"
  });

  it('refuses plain http to other hosts, reports a cancelled sign-in, and reads the old single-profile file', async () => {
    expect((await ag(['login', '--url', 'http://ag.example.com'])).err).toMatch(/must start with https/);
    const denied = await ag(['login', '--url', 'http://localhost:3000'], { openBrowser: browser('deny') } as never);
    expect(denied.code).toBe(1);
    expect(denied.err).toMatch(/cancelled in the browser/);
    const timeout = await ag(['login', '--url', 'http://localhost:3000', '--no-browser'], { loginTimeoutMs: 50 } as never);
    expect(timeout.err).toMatch(/timed out/);

    const { token } = await exchangeCliLogin(ctx, await (async () => { const p = pkce(); return { code: await approveCliLogin(ctx, { userId: 'm' }, { challenge: p.challenge, name: '', scope: 'read' }), verifier: p.verifier }; })());
    await fs.mkdir(path.dirname(cfgFile()), { recursive: true });
    await fs.writeFile(cfgFile(), JSON.stringify({ url: 'http://localhost:3000', token }));
    expect((await ag(['entities'])).code).toBe(0);
  });

  it('prints the confirmation code the approval page shows; a profile token never goes to another URL', async () => {
    let shown = '';
    const r = await ag(['login', '--url', 'http://localhost:3000'], { openBrowser: (link: string) => { shown = cliConfirmCode(new URL(link).searchParams.get('state')!); browser()(link); } } as never);
    expect(shown).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(r.err).toContain(`must show the code ${shown}`);
    const other = await ag(['entities', '--url', 'https://evil.example.com']);
    expect(other.code).toBe(2);
    expect(other.err).toMatch(/profile "default" is for http:\/\/localhost:3000/);
    const again = await ag(['login'], { openBrowser: browser() } as never); // URL remembered; old token mentioned
    expect(again.json().note).toMatch(/previous token still works/);
  });

  it('ag login --scope read gets a read token even if the approval form says write', async () => {
    expect((await ag(['login', '--url', 'http://localhost:3000', '--scope', 'read'], { openBrowser: browser() } as never)).json()).toMatchObject({ scope: 'read' });
  });

  it('macOS keychain: the token goes to `security -i` on stdin, never argv, and is read back', async () => {
    let stored = '';
    const calls: string[][] = [];
    const exec = async (cmd: string, args: string[], input?: string) => {
      calls.push([cmd, ...args]);
      if (args[0] === '-i') stored = / -w (\S+)\n$/.exec(input!)![1];
      if (args[0] === 'find-generic-password') return `${stored}\n`;
      return '';
    };
    expect((await ag(['login', '--url', 'http://localhost:3000', '--keychain'], { openBrowser: browser(), exec, platform: 'darwin' } as never)).json()).toMatchObject({ stored: 'keychain' });
    expect(stored).toMatch(/^ag_/);
    expect(calls.flat().join(' ')).not.toContain(stored);
    const silent = async (_c: string, args: string[]) => (args[0] === 'find-generic-password' ? 'old\n' : ''); // -i "succeeded" but wrote nothing
    expect((await ag(['login', '--url', 'http://localhost:3000', '--keychain'], { openBrowser: browser(), exec: silent, platform: 'darwin' } as never)).err).toMatch(/did not read back/);
  });

  it('macOS keychain failures never echo the token (Node puts argv in the error message)', async () => {
    const exec = async (_cmd: string, args: string[]) => {
      throw Object.assign(new Error(`Command failed: security ${args.join(' ')}`), { code: 51, stderr: 'security: SecKeychainItemCreateFromContent: User interaction is not allowed.\n' });
    };
    const r = await ag(['login', '--url', 'http://localhost:3000', '--keychain'], { openBrowser: browser(), exec, platform: 'darwin' } as never);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/keychain write failed: security: SecKeychainItemCreateFromContent/);
    expect(r.err).not.toMatch(/ag_[A-Za-z0-9]/);
  });

  it('--keychain keeps the token in the OS store (secret-tool on Linux), not in the file', async () => {
    const store = new Map<string, string>();
    const exec = async (cmd: string, args: string[], input?: string) => {
      expect(cmd).toBe('secret-tool');
      const profile = args[args.indexOf('profile') + 1];
      if (args[0] === 'store') store.set(profile, input!);
      if (args[0] === 'lookup') return store.get(profile) ?? '';
      if (args[0] === 'clear') store.delete(profile);
      return '';
    };
    const io = { openBrowser: browser(), exec, platform: 'linux' };
    expect((await ag(['login', '--url', 'http://localhost:3000', '--keychain'], io as never)).json()).toMatchObject({ stored: 'keychain' });
    const file = await fs.readFile(cfgFile(), 'utf8');
    expect(file).not.toMatch(/ag_/);
    expect(store.get('default')).toMatch(/^ag_/);
    expect((await ag(['entities'], io as never)).code).toBe(0);
    await ag(['logout'], io as never);
    expect(store.size).toBe(0);
    expect((await ag(['login', '--url', 'http://localhost:3000', '--keychain'], { ...io, platform: 'win32' } as never)).err).toMatch(/isn't supported on win32/);
  });
});

describe('ag connect / doctor', () => {
  const env = (token: string) => ({ AG_URL: 'http://localhost:3000', AG_TOKEN: token });
  let token: string;
  beforeEach(async () => {
    const p = pkce();
    ({ token } = await exchangeCliLogin(ctx, { code: await approveCliLogin(ctx, { userId: 'm' }, { challenge: p.challenge, name: '', scope: 'write' }), verifier: p.verifier }));
  });

  it('cursor: merges into ~/.cursor/mcp.json (private), keeps other servers; doctor confirms', async () => {
    const file = path.join(dir, 'home', '.cursor', 'mcp.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ mcpServers: { other: { url: 'https://x' } } }));
    expect((await ag(['doctor', 'cursor'], { env: env(token) })).json().checks.find((c: { check: string }) => c.check === 'cursor').ok).toBe(false);
    expect((await ag(['connect', 'cursor'], { env: env(token) })).code).toBe(0);
    const cfg = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(cfg.mcpServers).toEqual({ other: { url: 'https://x' }, artifactgate: { url: 'http://localhost:3000/mcp', headers: { Authorization: `Bearer ${token}` } } });
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    const doc = await ag(['doctor', 'cursor'], { env: env(token) });
    expect(doc.code).toBe(0);
    expect(doc.json().checks.map((c: { check: string; ok: boolean }) => [c.check, c.ok])).toEqual([['config', true], ['server', true], ['token', true], ['ag', true], ['cursor', true]]);
  });

  it('codex: replaces only our table in config.toml; --print writes nothing', async () => {
    const file = path.join(dir, 'home', '.codex', 'config.toml');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'model = "o4"\n\n[mcp_servers.artifactgate]\nurl = "https://old/mcp"\n\n[mcp_servers.artifactgate.env]\nX = "1"\n\n[mcp_servers.other]\ncommand = "x"\n');
    const printed = await ag(['connect', 'codex', '--print'], { env: env(token) });
    expect(printed.json().add).toContain('url = "http://localhost:3000/mcp"');
    expect(await fs.readFile(file, 'utf8')).toContain('https://old/mcp');
    expect((await ag(['connect', 'codex'], { env: env(token) })).code).toBe(0);
    const toml = await fs.readFile(file, 'utf8');
    expect(toml).toBe(`model = "o4"\n\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.artifactgate]\nurl = "http://localhost:3000/mcp"\nhttp_headers = { Authorization = "Bearer ${token}" }\n`);
    expect((await ag(['doctor', 'codex'], { env: env(token) })).code).toBe(0);
  });

  it('codex: quoted keys, brackets in keys and multi-line strings survive; other forms of our entry are refused', async () => {
    const file = path.join(dir, 'home', '.codex', 'config.toml');
    await fs.mkdir(path.dirname(file), { recursive: true });
    const keep = '[projects."/home/me/[wip]"]\ntrust_level = "trusted"\n\n[notes]\ntext = \"\"\"\n[mcp_servers.artifactgate]\nnot a table\n\"\"\"\n';
    await fs.writeFile(file, `[mcp_servers."artifactgate"]\r\nurl = "https://old/mcp"\r\n\n${keep}`);
    expect((await ag(['connect', 'codex'], { env: env(token) })).code).toBe(0);
    const toml = await fs.readFile(file, 'utf8');
    expect(toml.startsWith(keep)).toBe(true);
    expect(toml).not.toContain('https://old/mcp');
    expect(toml.match(/\[mcp_servers\.artifactgate\]/g)).toHaveLength(2); // ours + the one inside the string
    for (const other of ['mcp_servers.artifactgate.url = "x"\n', '[mcp_servers]\nartifactgate = { url = "x" }\n', 'mcp_servers = { artifactgate = { url = "x" } }\n']) {
      await fs.writeFile(file, other);
      const r = await ag(['connect', 'codex'], { env: env(token) });
      expect(r.err).toMatch(/can't rewrite/);
      expect(await fs.readFile(file, 'utf8')).toBe(other);
    }
  });

  it('claude: replaces the user-scope entry through the claude CLI; doctor reports a bad token', async () => {
    const calls: string[][] = [];
    let piped = '';
    const exec = async (cmd: string, args: string[], input?: string) => {
      calls.push([cmd, ...args]);
      if (input) piped = input;
      if (args[1] === 'get') return 'artifactgate:\n  Type: http\n  URL: http://localhost:3000/mcp\n';
      return '';
    };
    expect((await ag(['connect', 'claude'], { env: env(token), exec } as never)).code).toBe(0);
    expect(calls).toEqual([
      ['claude', 'mcp', 'remove', '--scope', 'user', 'artifactgate'],
      ['claude', 'mcp', 'add-json', '--scope', 'user', 'artifactgate', '-'],
    ]);
    expect(JSON.parse(piped)).toEqual({ type: 'http', url: 'http://localhost:3000/mcp', headers: { Authorization: `Bearer ${token}` } }); // on stdin, not argv
    expect((await ag(['doctor', 'claude'], { env: env(token), exec } as never)).code).toBe(0);
    const bad = await ag(['doctor'], { env: env('ag_bogus') });
    expect(bad.code).toBe(1);
    expect(bad.json().checks.find((c: { check: string }) => c.check === 'token')).toMatchObject({ ok: false, detail: expect.stringMatching(/unauthorized/) });
    expect((await ag(['connect', 'vim'], { env: env(token) })).err).toMatch(/connect takes one of/);
  });
});
