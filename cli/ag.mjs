#!/usr/bin/env node
// ag — ArtifactGate command line for agents that can't use MCP.
// One file, no dependencies, Node >= 18. It calls the same MCP tools as an MCP client
// (JSON-RPC over HTTP to <url>/mcp) with the same ag_… API token.
import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { parseArgs } from 'node:util';

// Bump whenever this file changes (date; a second change that day: 2026-11-24.2). The server reports the version it
// ships (capabilities → clients.ag), so older copies know to update; tests/client-versions.test.ts enforces the bump.
export const VERSION = '2026-12-20';

/** a newer than b, for versions like 2026-11-24 or 2026-11-24.2 (missing → never newer). */
export function isNewer(a, b) {
  if (!a || !b) return false;
  const pa = String(a).split(/[-.]/).map(Number);
  const pb = String(b).split(/[-.]/).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

const HELP = `ag — ArtifactGate CLI

Usage: ag <command> [args] [options]

  entities                                   Entities you can see
  search <query> [--entity e] [--limit n]    Search titles and artifact content
  projects <entity> [--tag t]... [--any] [--archived] [--limit n] [--offset n]
                                             Projects in an entity (--archived: include archived)
  project create <entity> <name>             Create a project (you own it)
  project rename <entity> <project> <name>   Rename a project (slug and links stay)
  project archive|unarchive <entity> <project>
                                             Archived = hidden, no new artifacts or versions
  folders <entity> [--project p] [--limit n] [--offset n]
                                             Folders of a project (without --project: folders
                                             shared with you on their own)
  folder create <entity> <name> [--project p] [--parent folder]
                                             Create a folder (two levels at most; you own it)
  folder rename <entity> <folder> <name> [--project p]
  folder delete <entity> <folder> [--project p]
                                             Delete a folder with everything in it (restorable
                                             for 30 days). <folder>: a path inside --project
                                             ("reports/2026"), or the folder's slug without it
  list <entity> [--project p] [--folder f] [--tag t]... [--any] [--limit n] [--offset n]
                                             Artifacts in an entity / project / folder
  publish <file|dir> --entity e --title t [--project p] [--folder f] [--kind html|markdown|file]
          [--tag t]... [-m message] [--staged]
                                             Publish a new artifact (--folder: missing folders
                                             in --project are created)
  move <artifact_id> --entity e [--project p] [--folder f] | --no-project
                                             Move into a folder / a project's root / out of
                                             projects; access follows the new place
  update <artifact_id> <file|dir> [-m message] [--expect n] [--staged]
                                             Publish a new version (--expect: refuse unless
                                             vn is still the latest)
  update <artifact_id> [file|dir] --partial [--remove path]...
                                             Change only some files (e.g. data.json): the rest
                                             of the latest version is kept
  export <artifact_id> <dir>                 The artifact's history as a git repository: one commit
                                             per version (tags v1, v2, …); needs git
  watch <artifact_id> <file|dir> [-m message] [--interval ms] [--quiet ms]
                                             Keep an artifact in step with local files: each
                                             burst of saves becomes one version (changed files
                                             only; a directory's deleted files are removed)
  versions <artifact_id> [--limit n] [--offset n]
                                             Every version, newest first
  diff <artifact_id> <from> [to]             What changed between versions (to: latest)
  delete <artifact_id>                       Delete (restorable for 30 days)
  restore <artifact_id> <version> [--expect n]
                                             Make an old version current (as a new version)
  get <artifact_id> [--version n]            Metadata, files and entry text
  read <artifact_id> <path> [--version n] [--offset n] [--max-bytes n] [--out file]
                                             Read one file: up to 200 KB per call (truncated,
                                             next_offset); --out writes the whole file's raw bytes
  comments <artifact_id> [--unresolved] [--version n] [--limit n] [--offset n]
                                             Review threads
  comment <artifact_id> <body> [--quote text | --region x,y,w,h] [--file path] [--version n]
                                             Start a thread (optionally pinned to a quote)
  reply <comment_id> <body>                  Reply to a thread
  resolve <comment_id> [--reopen]            Resolve (or reopen) a thread
  resolve <artifact_id> --all [--version n]  Resolve every open thread (at most 500)
  thread <comment_id>                        One thread (any comment id in it)
  edit-comment <comment_id> <body>           Change your comment
  delete-comment <comment_id>                Delete your comment
  inbox [--entity e] [--project p] [--artifact id] [--status s] [--limit n]
                                             Queued agent feedback dispatches
  claim [dispatch_id] [--entity e] [--project p] [--artifact id] [--lease sec]
                                             Claim a queued dispatch and fetch threads
  done <dispatch_id> [-m summary] [--version n]
                                             Mark a feedback dispatch completed
  tags project <slug> --entity e [tag...]    Replace a project's tags (no tags = remove all)
  tags artifact <artifact_id> [tag...]       Replace an artifact's tags (no tags = remove all)
  capabilities                               Upload limit, kinds, rate limits, features
  tools                                      Raw MCP tool list

  login [--url u] [--profile p] [--scope read|write] [--keychain] [--no-browser]
                                             Sign in through the browser; saves a token (90 days)
  logout [--profile p]                       Forget a profile's token (revoke it in Settings › API tokens)
  profiles                                   Saved profiles (never prints tokens)
  connect <claude|codex|cursor> [--profile p] [--print]
                                             Register ArtifactGate as an MCP server in that agent
  doctor [claude|codex|cursor] [--profile p] Check config, server, token, ag version (and the agent's MCP entry)
  version [--profile p]                      This ag's version, and the latest the server offers

Connection: --url/--token, else AG_URL/AG_TOKEN, else a profile (--profile, AG_PROFILE, or the default one)
in ~/.config/artifactgate/config.json, written by "ag login". Tokens go in that file (mode 600), or in the
OS keychain with --keychain (macOS Keychain, or secret-tool on Linux). The old {"url", "token"} file still works.
Each request waits at most 120 s (--timeout s, or AG_TIMEOUT).
Output is JSON on stdout; notes (more results, queued feedback) on stderr. Exit codes: 0 ok, 1 server/tool
error, 2 usage error.
A single file must be UTF-8 .html/.md/.txt; a directory is sent whole (dotfiles and node_modules skipped).
Over 4 MB (or with --staged), publish/update send files one by one and skip those the server already has.`;

const OPTIONS = {
  url: { type: 'string' }, token: { type: 'string' },
  entity: { type: 'string' }, project: { type: 'string' }, folder: { type: 'string' }, parent: { type: 'string' }, 'no-project': { type: 'boolean' }, title: { type: 'string' }, kind: { type: 'string' },
  tag: { type: 'string', multiple: true }, any: { type: 'boolean' },
  message: { type: 'string', short: 'm' }, version: { type: 'string' }, out: { type: 'string' }, expect: { type: 'string' },
  unresolved: { type: 'boolean' }, quote: { type: 'string' }, region: { type: 'string' }, file: { type: 'string' }, reopen: { type: 'boolean' },
  artifact: { type: 'string' }, status: { type: 'string' }, lease: { type: 'string' },
  limit: { type: 'string' }, offset: { type: 'string' }, timeout: { type: 'string' }, 'max-bytes': { type: 'string' }, archived: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  staged: { type: 'boolean' }, partial: { type: 'boolean' }, remove: { type: 'string', multiple: true }, interval: { type: 'string' }, quiet: { type: 'string' }, all: { type: 'boolean' }, profile: { type: 'string' }, scope: { type: 'string' }, keychain: { type: 'boolean' }, 'no-browser': { type: 'boolean' }, print: { type: 'boolean' },
};
const AGENTS = ['claude', 'codex', 'cursor'];
const STAGED_OVER = 4 * 1024 * 1024; // bytes: above this, publish/update go through a staged upload
const PROFILE = /^[A-Za-z0-9._-]{1,40}$/;
const SERVER = 'artifactgate'; // MCP server name registered in agents
const SINGLE = /\.(html|htm|md|markdown|txt)$/i; // files that can be a whole artifact on their own

class Usage extends Error {}
class Failure extends Error {}

// XDG: a relative XDG_CONFIG_HOME is ignored.
const configFile = (env) => path.join(env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(env.HOME || os.homedir(), '.config'), 'artifactgate', 'config.json');

/** Same derivation as cliConfirmCode on the server: shown in the terminal and on the approval page. */
const confirmCode = (state) => {
  const h = crypto.createHash('sha256').update(`ag-login:${state}`).digest('hex').slice(0, 8).toUpperCase();
  return `${h.slice(0, 4)}-${h.slice(4)}`;
};
const redact = (s) => String(s ?? '').replace(/ag_[A-Za-z0-9_-]+/g, 'ag_…');

/** Atomic private write: a 0600 temp file next to the target (through symlinks), then rename over it. */
async function writePrivate(file, text) {
  let target = file;
  try { target = await fs.realpath(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, text, { mode: 0o600, flag: 'wx' }); // wx: never reuse a file someone else made
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
  return target;
}

/** {default, profiles: {name: {url, token?, keychain?}}}; the old single {url, token} file is profile "default". */
function normalizeConfig(c) {
  if (!c || typeof c !== 'object') return { profiles: {} };
  if (c.profiles && typeof c.profiles === 'object') return { default: typeof c.default === 'string' ? c.default : undefined, profiles: { ...c.profiles } };
  return c.url || c.token ? { default: 'default', profiles: { default: { url: c.url, token: c.token } } } : { profiles: {} };
}

async function defaultWriteConfig(env, cfg) {
  return writePrivate(configFile(env), `${JSON.stringify(cfg, null, 2)}\n`);
}

/** OS credential store via its own CLI: macOS `security`, Linux `secret-tool` (libsecret). Windows: not yet. */
const runner = (io) => io.exec ?? ((cmd, args, input) => new Promise((resolve, reject) => {
  const child = execFile(cmd, args, { timeout: 30_000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  if (input !== undefined) child.stdin.end(input);
}));

function keychain(io) {
  const run = runner(io);
  const platform = io.platform ?? process.platform;
  // Never e.message: Node puts the whole argv in it, and macOS `security -w` has the token there.
  const fail = (what) => (e) => { throw new Failure(`keychain ${what} failed: ${e.code === 'ENOENT' ? `${platform === 'darwin' ? 'security' : 'secret-tool'} not found` : redact(String(e.stderr ?? '').trim().split('\n')[0]) || `exit ${e.code ?? '?'}`}`); };
  if (platform === 'darwin') {
    const get = async (p) => (await run('security', ['find-generic-password', '-s', SERVER, '-a', p, '-w']).catch(fail('read'))).trim();
    return {
      // `security -i` reads the command from stdin: `-w <token>` as an argument would show in ps to other local users.
      // Its exit code isn't reliable for a failed command in that mode, so the write is read back.
      set: async (p, token) => {
        if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Failure('keychain write failed: unexpected token format'); // one line, nothing to quote
        await run('security', ['-i'], `add-generic-password -U -s ${SERVER} -a ${p} -w ${token}\n`).catch(fail('write'));
        if ((await get(p).catch(() => '')) !== token) throw new Failure('keychain write failed: the token did not read back');
      },
      get,
      del: (p) => run('security', ['delete-generic-password', '-s', SERVER, '-a', p]).catch(() => {}),
    };
  }
  if (platform === 'linux') {
    return {
      set: (p, token) => run('secret-tool', ['store', `--label=ArtifactGate (${p})`, 'service', SERVER, 'profile', p], token).catch(fail('write')),
      get: async (p) => (await run('secret-tool', ['lookup', 'service', SERVER, 'profile', p]).catch(fail('read'))).trim(),
      del: (p) => run('secret-tool', ['clear', 'service', SERVER, 'profile', p]).catch(() => {}),
    };
  }
  const no = async () => { throw new Usage(`--keychain isn't supported on ${platform} yet: leave it out to keep the token in the config file`); };
  return { set: no, get: no, del: async () => {} };
}

async function defaultReadConfig(env) {
  const file = configFile(env);
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Usage(`cannot read ${file} (${e.code})`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Usage(`${file} is not valid JSON`); // never echo the parser's snippet: it would show part of the token
  }
}

// Symlinks are never followed (one could point outside the folder, e.g. at ~/.ssh): they are skipped and reported.
async function walk(root, rel = '', skipped = []) {
  const out = [];
  for (const d of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    if (d.name.startsWith('.') || d.name === 'node_modules') continue;
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isSymbolicLink()) skipped.push(r);
    else if (d.isDirectory()) out.push(...(await walk(root, r, skipped)));
    else if (d.isFile()) out.push(r);
  }
  return out;
}

/**
 * A .html/.md/.txt file becomes `content`; any other single file (image, PDF, video, archive, …) becomes a `file`
 * artifact; a directory becomes `files[]`. Files hold raw bytes (`data`); `wire` turns them into base64 only for an
 * inline request, so a staged upload never holds a base64 copy.
 */
async function readBody(p, warn = () => {}) {
  const st = await fs.stat(p).catch(() => { throw new Usage(`no such file or directory: ${p}`); });
  if (!st.isDirectory()) {
    if (!SINGLE.test(p)) {
      return { kind: 'file', body: { files: [{ path: path.basename(p), data: await fs.readFile(p) }] } };
    }
    let content;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(p));
    } catch {
      throw new Usage(`${p} is not valid UTF-8 text`);
    }
    return { kind: /\.(md|markdown)$/i.test(p) ? 'markdown' : 'html', body: { content } };
  }
  const skipped = [];
  const names = await walk(p, '', skipped);
  if (skipped.length) warn(`skipped ${skipped.length} symlink(s), not followed: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ', …' : ''}`);
  const files = await mapLimit(names, READ_CONCURRENCY, async (n) => ({ path: n, data: await fs.readFile(path.join(p, n)) }));
  return { kind: names.includes('index.md') && !names.includes('index.html') ? 'markdown' : 'html', body: { files } };
}

const int = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Usage(`--${name} must be a positive integer`);
  return n;
};
const nonneg = (v, name) => (v === undefined ? undefined : v === '0' ? 0 : int(v, name));
const paging = (o) => ({ limit: int(o.limit, 'limit'), offset: nonneg(o.offset, 'offset') });
/** The server answers compact JSON (tokens); people read it indented. */
const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
const READ_CHUNK = 2 * 1024 * 1024; // ag read --out: bytes per call (a reply carries them as base64 or text)
const READ_CONCURRENCY = 16; // a directory's files read at once (thousands at once → EMFILE)
const TIMEOUT_S = 120; // per request, unless --timeout / AG_TIMEOUT
/** `Promise.all(items.map(fn))` with at most `limit` in flight, in order. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
/** Request arguments as sent inline: raw `data` files become base64 here, once. */
const wire = (args) => (args.files ? { ...args, files: args.files.map((f) => (f.data ? { path: f.path, content: f.data.toString('base64'), encoding: 'base64' } : f)) } : args);
const sizeOf = (args) => (args.files
  ? args.files.reduce((n, f) => n + (f.data ? f.data.length : Buffer.byteLength(f.content, f.encoding === 'base64' ? 'base64' : 'utf8')), 0)
  : Buffer.byteLength(args.content ?? ''));
const need = (v, what) => {
  if (!v) throw new Usage(`missing ${what}`);
  return v;
};
const tagFilter = (o) => ({ ...(o.tag ? { tags: o.tag } : {}), ...(o.any ? { match: 'any' } : {}) });

/** Server URL for login: https, or http only to this machine. */
function serverUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Usage(`not a URL: ${raw}`); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Usage('the server URL must start with https:// (http only for localhost)');
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
}

/** Waits for the browser to come back to http://127.0.0.1:<port>/callback with our state. */
function listenOnce(state, timeoutMs) {
  return new Promise((resolveListen, rejectListen) => {
    let done;
    const result = new Promise((r) => { done = r; });
    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
      if (u.searchParams.get('state') !== state) { res.writeHead(400, { 'content-type': 'text/plain' }).end('This sign-in is not for the ag login that is waiting. Run ag login again.'); return; }
      const code = u.searchParams.get('code');
      const msg = code ? 'Signed in. You can close this tab and go back to the terminal.' : 'Sign-in cancelled. You can close this tab.';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        .end(`<!doctype html><meta charset="utf-8"><title>ag login</title><p style="font:16px system-ui,sans-serif;margin:3rem">${msg}</p>`);
      done(code ? { code } : { error: u.searchParams.get('error') || 'no code' });
    });
    const timer = setTimeout(() => done({ error: `timed out after ${Math.round(timeoutMs / 1000)} s waiting for the browser` }), timeoutMs);
    server.on('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen({
      port: server.address().port, result,
      close: () => { clearTimeout(timer); server.close(); server.closeAllConnections?.(); },
    }));
  });
}

function openBrowser(link) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [link]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', link]] // no cmd.exe: & in the URL stays literal
      : ['xdg-open', [link]];
  try {
    const c = spawn(cmd, args, { stdio: 'ignore', detached: true });
    c.on('error', () => {});
    c.unref();
  } catch { /* the link is printed anyway */ }
}

const readJsonFile = async (file) => {
  let text;
  try { text = await fs.readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  try { return JSON.parse(text); } catch { throw new Failure(`${file} is not valid JSON: fix it, or use --print and add the entry by hand`); }
};
/**
 * Codex config.toml without our [mcp_servers.artifactgate] table (and its sub-tables); every other byte kept.
 * A small line scanner: table headers with bare/"quoted"/'literal' keys, multi-line strings skipped. If the server
 * is defined any other way (dotted keys, inline table) it throws instead of guessing: appending would duplicate it.
 */
function parseKeyPath(src, i, stop) {
  const keys = [];
  for (;;) {
    while (src[i] === ' ' || src[i] === '\t') i++;
    let k;
    if (src[i] === '"') {
      k = '';
      for (i++; i < src.length && src[i] !== '"'; i++) {
        if (src[i] === '\\') { i++; k += src[i] === 'u' || src[i] === 'U' ? '?' : src[i]; } else k += src[i];
      }
      if (src[i] !== '"') return null;
      i++;
    } else if (src[i] === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) return null;
      k = src.slice(i + 1, j);
      i = j + 1;
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i));
      if (!m) return null;
      k = m[0];
      i += k.length;
    }
    keys.push(k);
    while (src[i] === ' ' || src[i] === '\t') i++;
    if (src[i] === '.') { i++; continue; }
    return stop.includes(src[i]) ? { keys, end: i } : null;
  }
}
const ML = ['"""', "'''"];
function withoutCodexEntry(toml) {
  const ours = (keys) => keys[0] === 'mcp_servers' && keys[1] === SERVER;
  const out = [];
  let skipping = false;
  let table = [];
  let ml = null; // open multi-line string delimiter
  for (const line of toml.split('\n')) {
    if (ml) {
      if (line.split(ml).length % 2 === 0) ml = null; // an odd number of delimiters closes it
      if (!skipping) out.push(line);
      continue;
    }
    const t = line.trimStart();
    if (t.startsWith('[')) {
      const k = parseKeyPath(t, t.startsWith('[[') ? 2 : 1, [']']);
      if (k) {
        table = k.keys;
        skipping = ours(table);
        if (!skipping) out.push(line);
        continue;
      }
    }
    const k = t && !t.startsWith('#') ? parseKeyPath(t, 0, ['=']) : null;
    if (k) {
      const full = [...table, ...k.keys];
      const rest = t.slice(k.end + 1);
      if (!skipping && (ours(full) || (full.length === 1 && full[0] === 'mcp_servers' && rest.includes(SERVER)))) {
        throw new Failure(`${SERVER} is already defined in Codex's config.toml in a form ag can't rewrite: remove it by hand, or use --print`);
      }
      for (const d of ML) if (rest.split(d).length === 2) { ml = d; break; } // opens and doesn't close on this line
    }
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n*$/, '\n');
}
const agentPaths = (env) => {
  const home = env.HOME || os.homedir();
  return { cursor: path.join(home, '.cursor', 'mcp.json'), codex: path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml') };
};

export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  const doFetch = io.fetch ?? globalThis.fetch;
  const readConfig = io.readConfig ?? (() => defaultReadConfig(env));
  const writeConfig = io.writeConfig ?? ((cfg) => defaultWriteConfig(env, cfg));
  const print = (v) => stdout(`${JSON.stringify(v, null, 2)}\n`);

  /** flags > --profile > AG_URL/AG_TOKEN > AG_PROFILE / the default profile. */
  async function connection(o) {
    let url = o.url;
    let token = o.token;
    let source = url || token ? 'flags' : undefined;
    if (!o.profile && (env.AG_URL || env.AG_TOKEN)) {
      url ??= env.AG_URL;
      token ??= env.AG_TOKEN;
      source ??= 'env';
    }
    if (!url || !token) { // config file only when needed: a broken one shouldn't block env users
      const cfg = normalizeConfig(await readConfig());
      const name = o.profile ?? env.AG_PROFILE ?? cfg.default ?? 'default';
      const prof = cfg.profiles[name];
      if ((o.profile || env.AG_PROFILE) && !prof) throw new Usage(`no profile "${name}": see "ag profiles", or run "ag login --profile ${name}"`);
      if (prof) {
        const norm = (u) => String(u ?? '').replace(/\/+$/, '');
        // A profile's token only ever goes to that profile's server.
        if (!token && url && norm(url) !== norm(prof.url)) throw new Usage(`profile "${name}" is for ${prof.url}, not ${url}: pass --token (or AG_TOKEN), or drop --url`);
        url ??= prof.url;
        if (!token) token = prof.keychain ? await keychain(io).get(name) : prof.token;
        source ??= `profile ${name}`;
      }
    }
    if (!url || !token) throw new Usage('no server configured: run "ag login --url https://…" (or set AG_URL and AG_TOKEN)');
    url = String(url).replace(/\/+$/, '');
    // A bad header value makes fetch throw with the whole header in the message: check first, never echo it.
    if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token)) throw new Usage('token contains invalid characters (check for line breaks or quotes)');
    const t = o.timeout ?? env.AG_TIMEOUT;
    const seconds = t === undefined ? TIMEOUT_S : Number(t);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Usage('--timeout / AG_TIMEOUT must be a number of seconds');
    return { url, token, source, timeoutMs: seconds * 1000 };
  }

  async function mcp({ url, token, timeoutMs = TIMEOUT_S * 1000 }, rpc) {
    let res;
    let text;
    try {
      res = await doFetch(`${url}/mcp`, {
        method: 'POST', signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error', // never resend the token elsewhere; a POST can't survive a redirect anyway
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...rpc }),
      });
      text = await res.text();
    } catch (e) {
      if (e?.name === 'TimeoutError') throw new Failure(`timed out after ${timeoutMs / 1000} s waiting for ${url}/mcp (raise it with --timeout or AG_TIMEOUT)`);
      throw new Failure(`cannot reach ${url}/mcp: ${e.cause?.code ?? e.cause?.message ?? e.message} (redirects are not followed: set AG_URL to the final https URL)`);
    }
    if (res.status === 401) throw new Failure('unauthorized: the server rejected the token (check AG_TOKEN; it may be revoked or expired)');
    if (res.status === 429) throw new Failure(`rate limited by the server: try again in ${res.headers.get('retry-after') ?? 'a few'} s`);
    if (res.status === 413) throw new Failure('request body too large: the server limits upload size (MAX_UPLOAD_BYTES)');
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      throw new Failure(`HTTP ${res.status} from ${url}/mcp: ${text.slice(0, 200)}`);
    }
    if (msg.error) throw new Failure(`mcp error ${msg.error.code}: ${msg.error.message}`);
    return msg;
  }

  // Notes the server adds after a result (e.g. queued review feedback): stderr, each once per run, so stdout stays JSON.
  const hinted = new Set();
  const hints = (msg) => {
    for (const c of msg.result?.content?.slice(1) ?? []) {
      if (c?.type === 'text' && c.text && !hinted.has(c.text)) { hinted.add(c.text); stderr(`ag: ${c.text}\n`); }
    }
  };
  const tool = async (conn, name, args) => {
    const msg = await mcp(conn, { method: 'tools/call', params: { name, arguments: args } });
    const text = msg.result?.content?.[0]?.text ?? '';
    if (msg.result?.isError) throw new Failure(text);
    hints(msg);
    return JSON.parse(text);
  };

  /** begin_upload → PUT only the contents the server lacks → commit_upload (one idempotency key per run). */
  async function staged(conn, args, update) {
    const rest = { ...args };
    delete rest.content;
    delete rest.files;
    delete rest.path;
    let files = args.files;
    if (!files) {
      // One text file: its path depends on the artifact's kind (index.html / index.md, or its own name for a file artifact).
      const kind = update ? (await tool(conn, 'get_artifact', { artifact_id: args.artifact_id })).kind : args.kind;
      files = [{ path: kind === 'file' ? args.path : kind === 'markdown' ? 'index.md' : 'index.html', content: args.content, encoding: 'utf8' }];
    }
    const bytes = files.map((f) => ({ path: f.path, data: f.data ?? Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8') }));
    const declared = bytes.map((f) => ({ path: f.path, sha256: crypto.createHash('sha256').update(f.data).digest('hex'), size: f.data.length }));
    const beginArgs = { ...(update ? { artifact_id: rest.artifact_id, message: rest.message, expected_version: rest.expected_version, partial: rest.partial, remove: rest.remove } : rest), files: declared };
    // Same request → same key: rerunning the command after a lost answer resumes (or returns) the same upload.
    const key = `ag-${crypto.createHash('sha256').update(JSON.stringify(beginArgs)).digest('base64url').slice(0, 32)}`;
    const begin = await tool(conn, 'begin_upload', { ...beginArgs, idempotency_key: key });
    const bySha = new Map(declared.map((d, i) => [d.sha256, bytes[i].data]));
    let sent = 0;
    for (const m of begin.missing) {
      if (!bySha.has(m.sha256)) continue;
      const data = bySha.get(m.sha256);
      bySha.delete(m.sha256); // same content under two paths: send once
      let res;
      for (let attempt = 1; ; attempt++) {
        try {
          res = await doFetch(`${conn.url}/api/uploads/${encodeURIComponent(begin.upload_id)}/files/${m.sha256}`, {
            method: 'PUT', redirect: 'error', body: data, signal: AbortSignal.timeout(conn.timeoutMs ?? TIMEOUT_S * 1000),
            headers: { authorization: `Bearer ${conn.token}`, 'content-type': 'application/octet-stream', 'content-length': String(data.length) },
          });
        } catch (e) {
          if (attempt < 3) { await new Promise((r) => setTimeout(r, 500 * attempt)); continue; }
          throw new Failure(`upload of ${m.path} failed: ${e?.name === 'TimeoutError' ? `timed out after ${(conn.timeoutMs ?? TIMEOUT_S * 1000) / 1000} s (raise it with --timeout or AG_TIMEOUT)` : e.cause?.code ?? e.message}`);
        }
        if ((res.status >= 500 || res.status === 429) && attempt < 3) { await new Promise((r) => setTimeout(r, 500 * attempt)); continue; }
        break;
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const why = typeof err.error === 'string' ? err.error : err.error?.message ?? `HTTP ${res.status}`;
        throw new Failure(`upload of ${m.path} failed: ${why}`);
      }
      sent++;
    }
    stderr(`ag: sent ${sent} of ${declared.length} file(s); the server already had the rest\n`);
    // Repeat-safe on the server: retry when the answer was lost on the way.
    for (let attempt = 1; ; attempt++) {
      try {
        return await tool(conn, 'commit_upload', { upload_id: begin.upload_id });
      } catch (e) {
        if (attempt >= 3 || !(e instanceof Failure) || !/^cannot reach|HTTP 5\d\d|rate limited/.test(e.message)) throw e;
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }

  const LOCAL = {
    async login(o) {
      const name = o.profile ?? env.AG_PROFILE ?? 'default';
      if (!PROFILE.test(name)) throw new Usage('--profile is 1-40 letters, digits, dot, dash or underscore');
      const scope = o.scope ?? 'write';
      if (scope !== 'read' && scope !== 'write') throw new Usage('--scope must be read or write');
      const cfg = normalizeConfig(await readConfig());
      const raw = o.url ?? env.AG_URL ?? cfg.profiles[name]?.url;
      if (!raw) throw new Usage('first sign-in needs the server: ag login --url https://your-artifactgate');
      const url = serverUrl(raw);
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const state = crypto.randomBytes(16).toString('base64url');
      const wait = await listenOnce(state, io.loginTimeoutMs ?? 5 * 60_000);
      let got;
      try {
        const link = `${url}/cli/login?${new URLSearchParams({ port: String(wait.port), state, challenge, name: io.hostname ?? os.hostname(), scope })}`;
        stderr(`Sign in and approve in the browser${o['no-browser'] ? '' : ' (opening it now)'}:\n  ${link}\nThe page must show the code ${confirmCode(state)}.\n`);
        if (!o['no-browser']) (io.openBrowser ?? openBrowser)(link);
        got = await wait.result;
      } finally {
        wait.close();
      }
      if (got.error) throw new Failure(got.error === 'access_denied' ? 'sign-in was cancelled in the browser' : `sign-in failed: ${got.error}`);
      let res;
      try {
        res = await doFetch(`${url}/api/cli/token`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: got.code, verifier }) });
      } catch (e) {
        throw new Failure(`cannot reach ${url}: ${e.cause?.code ?? e.message}`);
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok || typeof body.token !== 'string') throw new Failure(`sign-in failed: ${body.error ?? `HTTP ${res.status}`}`);
      Object.assign(cfg, normalizeConfig(await readConfig())); // re-read: the browser step can take minutes
      const prev = cfg.profiles[name];
      if (o.keychain) {
        await keychain(io).set(name, body.token);
        cfg.profiles[name] = { url, keychain: true };
      } else {
        if (prev?.keychain) await keychain(io).del(name);
        cfg.profiles[name] = { url, token: body.token };
      }
      cfg.default ??= name;
      const file = await writeConfig(cfg);
      print({
        profile: name, url, default: cfg.default === name, token_name: body.name, scope: body.scope, expires_at: body.expiresAt, stored: o.keychain ? 'keychain' : file,
        ...(prev ? { note: 'the profile\'s previous token still works until it expires: revoke it in Settings › API tokens' } : {}),
      });
      return 0;
    },

    async logout(o) {
      const cfg = normalizeConfig(await readConfig());
      const name = o.profile ?? env.AG_PROFILE ?? cfg.default ?? 'default';
      const prof = cfg.profiles[name];
      if (!prof) throw new Usage(`no profile "${name}" (see "ag profiles")`);
      if (prof.keychain) await keychain(io).del(name);
      delete cfg.profiles[name];
      if (cfg.default === name) cfg.default = Object.keys(cfg.profiles)[0];
      await writeConfig(cfg);
      print({ removed: name, default: cfg.default ?? null, note: 'the token keeps working until it expires or you revoke it in Settings › API tokens' });
      return 0;
    },

    async profiles() {
      const cfg = normalizeConfig(await readConfig());
      print(Object.entries(cfg.profiles).map(([name, p]) => ({ name, url: p.url, default: cfg.default === name, storage: p.keychain ? 'keychain' : 'file' })));
      return 0;
    },

    async connect(o, pos) {
      const agent = pos[0];
      if (!AGENTS.includes(agent)) throw new Usage(`connect takes one of: ${AGENTS.join(', ')}`);
      const { url, token } = await connection(o);
      const mcpUrl = `${url}/mcp`;
      const auth = `Bearer ${token}`;
      const files = agentPaths(env);
      if (agent === 'cursor') {
        const entry = { url: mcpUrl, headers: { Authorization: auth } };
        if (o.print) { print({ agent, file: files.cursor, add: { mcpServers: { [SERVER]: entry } } }); return 0; }
        const cfg = await readJsonFile(files.cursor);
        cfg.mcpServers = { ...(cfg.mcpServers ?? {}), [SERVER]: entry };
        await writePrivate(files.cursor, `${JSON.stringify(cfg, null, 2)}\n`);
        print({ connected: agent, server: SERVER, url: mcpUrl, where: files.cursor, next: 'restart Cursor (or reload MCP servers)' });
        return 0;
      }
      if (agent === 'codex') {
        const block = `[mcp_servers.${SERVER}]\nurl = ${JSON.stringify(mcpUrl)}\nhttp_headers = { Authorization = ${JSON.stringify(auth)} }\n`;
        if (o.print) { print({ agent, file: files.codex, add: block }); return 0; }
        let toml = '';
        try { toml = await fs.readFile(files.codex, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        const kept = withoutCodexEntry(toml);
        await writePrivate(files.codex, `${kept.trim() ? `${kept}\n` : ''}${block}`);
        print({ connected: agent, server: SERVER, url: mcpUrl, where: files.codex, next: 'start a new Codex session' });
        return 0;
      }
      const json = JSON.stringify({ type: 'http', url: mcpUrl, headers: { Authorization: auth } });
      const args = ['mcp', 'add-json', '--scope', 'user', SERVER];
      if (o.print) { print({ agent, command: ['claude', ...args, json] }); return 0; }
      if ((io.platform ?? process.platform) === 'win32') throw new Usage('on Windows, run "ag connect claude --print" and paste the command (claude is a .cmd shim ag can\'t start without a shell)');
      const run = runner(io);
      const removed = await run('claude', ['mcp', 'remove', '--scope', 'user', SERVER]).then(() => true, () => false); // replace an older entry
      // JSON on stdin (`-`), not argv: ps shows argv to other local users.
      await run('claude', [...args, '-'], json).catch((e) => {
        if (e.code === 'ENOENT') throw new Failure('claude not found on PATH: install Claude Code, or use --print');
        throw new Failure(`claude mcp add-json failed (${redact(String(e.stderr ?? '').trim().split('\n')[0]) || `exit ${e.code ?? '?'}`}; an old Claude Code can't read stdin: update it or use --print)${removed ? '; the previous artifactgate entry was removed: run ag connect claude again' : ''}`);
      });
      print({ connected: agent, server: SERVER, url: mcpUrl, where: 'Claude Code user config (claude mcp list)', next: 'start a new Claude Code session' });
      return 0;
    },

    async version(o) {
      const out = { version: VERSION };
      try {
        const clients = (await tool(await connection(o), 'capabilities', {})).clients;
        if (clients?.ag) Object.assign(out, { latest: clients.ag.version, update_available: isNewer(clients.ag.version, VERSION), download: clients.ag.download });
      } catch (e) {
        out.latest = null; // offline or not signed in: still say which version this is
        out.note = e.message;
      }
      print(out);
      return 0;
    },

    /**
     * Linked local files: scans <file|dir> every --interval ms (default 1000; polling, not fs.watch, so it behaves
     * the same on every OS and filesystem), and once nothing has changed for --quiet ms (default 1000) sends a partial
     * update with the files whose bytes differ from the artifact's (sha256 from get_artifact) — one version per burst
     * of saves. A directory is the whole artifact: files deleted locally are removed. A single file is only that path.
     * Runs until Ctrl-C (or io.signal); a failed send is reported and retried on the next scan.
     */
    async watch(o, pos) {
      const id = need(pos[0], '<artifact_id>');
      const src = need(pos[1], '<file|dir>');
      const every = int(o.interval, 'interval') ?? 1000;
      const quiet = int(o.quiet, 'quiet') ?? 1000;
      const st = await fs.stat(src).catch(() => { throw new Usage(`no such file or directory: ${src}`); });
      const dir = st.isDirectory();
      const conn = await connection(o);
      const fold = (p) => p.normalize('NFC').toLowerCase(); // the server stores paths folded
      const signal = io.signal ?? (() => { const ac = new AbortController(); process.once('SIGINT', () => ac.abort()); return ac.signal; })();
      const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });

      const scan = async () => {
        const snap = new Map();
        for (const rel of dir ? await walk(src) : [path.basename(src)]) {
          const abs = dir ? path.join(src, rel) : src;
          const s = await fs.stat(abs).catch(() => null); // deleted between listing and stat
          if (s) snap.set(fold(rel), { rel, abs, stamp: `${s.mtimeMs}:${s.size}` });
        }
        return snap;
      };
      const stamp = (snap) => [...snap].map(([k, v]) => `${k}\t${v.stamp}`).sort().join('\n');
      const remote = new Map((await tool(conn, 'get_artifact', { artifact_id: id })).files.map((f) => [fold(f.path), f.sha256]));

      const sync = async (snap) => {
        const files = [];
        for (const [k, v] of snap) {
          const data = await fs.readFile(v.abs).catch(() => null);
          if (!data) continue;
          const sha = crypto.createHash('sha256').update(data).digest('hex');
          if (remote.get(k) !== sha) files.push({ key: k, sha, file: { path: v.rel, data } });
        }
        const remove = dir ? [...remote.keys()].filter((k) => !snap.has(k)) : [];
        if (!files.length && !remove.length) return;
        const args = {
          artifact_id: id, files: files.map((f) => f.file), partial: true, ...(remove.length ? { remove } : {}), ...(o.message ? { message: o.message } : {}),
        };
        const out = sizeOf(args) > STAGED_OVER ? await staged(conn, args, true) : await tool(conn, 'update_artifact', wire(args));
        for (const f of files) remote.set(f.key, f.sha);
        for (const r of remove) remote.delete(r);
        stdout(`${JSON.stringify({ version: out.version, sent: files.map((f) => f.file.path), removed: remove })}\n`);
      };

      let snap = await scan();
      await sync(snap); // start in step: whatever differs right now
      stderr(`ag: watching ${src} → ${id} (Ctrl-C to stop)\n`);
      let seen = stamp(snap);
      let changedAt = null;
      while (!signal.aborted) {
        await sleep(every);
        if (signal.aborted) break;
        snap = await scan();
        const now = stamp(snap);
        if (now !== seen) { seen = now; changedAt = Date.now(); continue; } // still changing: wait for quiet
        if (changedAt === null || Date.now() - changedAt < quiet) continue;
        try {
          await sync(snap);
          changedAt = null;
        } catch (e) {
          stderr(`ag: ${e.message} (retrying)\n`); // keep changedAt: the next scan tries again
        }
      }
      return 0;
    },

    /** Git export: GET /api/artifacts/<id>/git-export (a fast-import stream) → git init + fast-import + checkout. */
    async export(o, pos) {
      const id = need(pos[0], '<artifact_id>');
      const dir = need(pos[1], '<dir>');
      const entries = await fs.readdir(dir).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
      if (entries?.length) throw new Usage(`${dir} is not empty: export into a new folder`);
      const conn = await connection(o);
      let res;
      try {
        res = await doFetch(`${conn.url}/api/artifacts/${encodeURIComponent(id)}/git-export`, { redirect: 'error', headers: { authorization: `Bearer ${conn.token}` } });
      } catch (e) {
        throw new Failure(`cannot reach ${conn.url}: ${e.cause?.code ?? e.message}`);
      }
      if (res.status === 401) throw new Failure('unauthorized: the server rejected the token (check AG_TOKEN; it may be revoked or expired)');
      if (res.status === 404 && !res.headers.get('content-type')?.includes('json')) throw new Failure('this server has no git export: update it');
      if (!res.ok) throw new Failure(((await res.json().catch(() => ({}))).error) ?? `HTTP ${res.status}`);
      const git = (args, input) => new Promise((resolve, reject) => {
        const child = spawn('git', args, { cwd: dir, stdio: [input ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
        let err = '';
        child.stderr.on('data', (d) => { err += d; });
        child.on('error', (e) => reject(new Failure(e.code === 'ENOENT' ? 'git not found: install git' : e.message)));
        child.on('close', (code) => (code === 0 ? resolve() : reject(new Failure(`git ${args[0]} failed: ${err.trim().split('\n').slice(-2).join(' ')}`))));
        if (input) Readable.fromWeb(input).on('error', (e) => child.stdin.destroy(e)).pipe(child.stdin);
      });
      await fs.mkdir(dir, { recursive: true });
      await git(['init', '-q', '-b', 'main']);
      await git(['fast-import', '--quiet', '--done'], res.body);
      await git(['reset', '-q', '--hard', 'main']); // fill the working tree with the latest version
      print({ dir: path.resolve(dir), versions: Number(res.headers.get('x-artifactgate-versions') ?? 0), branch: 'main' });
      return 0;
    },

    async doctor(o, pos) {
      const agent = pos[0];
      if (agent !== undefined && !AGENTS.includes(agent)) throw new Usage(`doctor takes one of: ${AGENTS.join(', ')} (or nothing)`);
      const checks = [];
      const add = (check, ok, detail) => checks.push({ check, ok, detail });
      let conn;
      try {
        conn = await connection(o);
        add('config', true, `using ${conn.source}`);
      } catch (e) {
        add('config', false, e.message);
      }
      if (conn) {
        try {
          const r = await doFetch(`${conn.url}/healthz`, { redirect: 'error' });
          add('server', r.ok, `${conn.url}/healthz → HTTP ${r.status}`);
        } catch (e) {
          add('server', false, `cannot reach ${conn.url}: ${e.cause?.code ?? e.cause?.message ?? e.message}`);
        }
        try {
          const msg = await mcp(conn, { method: 'tools/call', params: { name: 'capabilities', arguments: {} } });
          add('token', !msg.result?.isError, msg.result?.isError ? msg.result?.content?.[0]?.text : 'accepted');
          if (!msg.result?.isError) {
            const latest = JSON.parse(msg.result.content[0].text).clients?.ag;
            if (latest) add('ag', !isNewer(latest.version, VERSION), isNewer(latest.version, VERSION) ? `ag ${VERSION} is older than ${latest.version}: download ${latest.download}` : `ag ${VERSION} is current`);
          }
        } catch (e) {
          add('token', false, e.message);
        }
      }
      if (agent) {
        const want = conn ? `${conn.url}/mcp` : null;
        const files = agentPaths(env);
        try {
          if (agent === 'cursor') {
            const entry = (await readJsonFile(files.cursor)).mcpServers?.[SERVER];
            add('cursor', !!entry && (!want || entry.url === want), entry ? `${files.cursor}: ${entry.url}` : `no "${SERVER}" in ${files.cursor}: run ag connect cursor`);
          } else if (agent === 'codex') {
            let toml = '';
            try { toml = await fs.readFile(files.codex, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
            const has = toml !== withoutCodexEntry(toml) && toml.includes(`[mcp_servers.${SERVER}]`);
            const ok = has && (!want || toml.includes(`url = ${JSON.stringify(want)}`));
            add('codex', ok, has ? (ok ? `${files.codex}: ${want ?? 'entry found'}` : `${files.codex} points elsewhere: run ag connect codex`) : `no [mcp_servers.${SERVER}] in ${files.codex}: run ag connect codex`);
          } else {
            const out = await runner(io)('claude', ['mcp', 'get', SERVER]);
            add('claude', !want || out.includes(want), out.includes(want ?? '') ? `registered: ${want}` : 'registered, but with another URL: run ag connect claude');
          }
        } catch (e) {
          add(agent, false, e instanceof Failure ? e.message : e.code === 'ENOENT' && agent === 'claude' ? 'claude not found on PATH' : `not registered: run ag connect ${agent}`);
        }
      }
      const ok = checks.every((c) => c.ok);
      print({ ok, checks });
      return ok ? 0 : 1;
    },
  };

  try {
    let parsed;
    try {
      parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    } catch (e) {
      throw new Usage(e.message);
    }
    const { values: o, positionals: [cmd, ...pos] } = parsed;
    if (!cmd || cmd === 'help' || o.help) {
      stdout(`${HELP}\n`);
      return cmd || o.help ? 0 : 2;
    }
    if (Object.hasOwn(LOCAL, cmd)) return await LOCAL[cmd](o, pos);

    // Build the tool call first so usage errors never touch the network.
    let call;
    switch (cmd) {
      case 'entities': call = ['list_entities', {}]; break;
      case 'search': call = ['search', { query: need(pos[0], '<query>'), ...(o.entity ? { entity: o.entity } : {}), limit: int(o.limit, 'limit') }]; break;
      case 'projects': call = ['list_projects', { entity: need(pos[0], '<entity>'), ...tagFilter(o), ...(o.archived ? { include_archived: true } : {}), ...paging(o) }]; break;
      case 'project': {
        const [sub, entity, project, name] = pos;
        if (sub === 'create') {
          call = ['create_project', { entity: need(entity, '<entity>'), name: need(project, '<name>') }];
          break;
        }
        const ref = { entity: need(entity, '<entity>'), project: need(project, '<project>') };
        if (sub === 'rename') call = ['rename_project', { ...ref, name: need(name, '<name>') }];
        else if (sub === 'archive' || sub === 'unarchive') call = [`${sub}_project`, ref];
        else throw new Usage('project create <entity> <name> | rename|archive|unarchive <entity> <project> [name]');
        break;
      }
      case 'list': call = ['list_artifacts', { entity: need(pos[0], '<entity>'), ...(o.project ? { project: o.project } : {}), ...(o.folder ? { folder: o.folder } : {}), ...tagFilter(o), ...paging(o) }]; break;
      case 'folders': call = ['list_folders', { entity: need(pos[0], '<entity>'), ...(o.project ? { project: o.project } : {}), ...paging(o) }]; break;
      case 'folder': {
        const [sub, entity, a1, a2] = pos;
        const where = o.project ? { project: o.project } : {};
        if (sub === 'create') call = ['create_folder', { entity: need(entity, '<entity>'), name: need(a1, '<name>'), ...where, ...(o.parent ? { parent: o.parent } : {}) }];
        else if (sub === 'rename') call = ['rename_folder', { entity: need(entity, '<entity>'), folder: need(a1, '<folder>'), name: need(a2, '<name>'), ...where }];
        else if (sub === 'delete') call = ['delete_folder', { entity: need(entity, '<entity>'), folder: need(a1, '<folder>'), ...where }];
        else throw new Usage('folder create <entity> <name> | rename <entity> <folder> <name> | delete <entity> <folder> [--project p]');
        if (sub === 'create' && !o.project && !o.parent) throw new Usage('folder create needs --project (and/or --parent)');
        break;
      }
      case 'move': {
        const id = need(pos[0], '<artifact_id>');
        if (o['no-project']) {
          if (o.project || o.folder) throw new Usage('--no-project leaves out --project and --folder');
          call = ['move_artifact', { artifact_id: id, no_project: true }];
        } else {
          if (!o.project && !o.folder) throw new Usage('move needs --project and/or --folder, or --no-project');
          call = ['move_artifact', { artifact_id: id, entity: need(o.entity, '--entity'), ...(o.project ? { project: o.project } : {}), ...(o.folder ? { folder: o.folder } : {}) }];
        }
        break;
      }
      case 'publish': {
        const src = need(pos[0], '<file|dir>');
        need(o.entity, '--entity');
        need(o.title, '--title');
        if (o.kind && o.kind !== 'html' && o.kind !== 'markdown' && o.kind !== 'file') throw new Usage('--kind must be html, markdown or file');
        let { kind, body } = await readBody(src, (m) => stderr(`ag: ${m}\n`));
        if (o.kind === 'file' && body.content !== undefined) { // e.g. a .txt or .html kept as a file, not a page
          body = { files: [{ path: path.basename(src), data: Buffer.from(body.content) }] };
          kind = 'file';
        }
        call = ['publish_artifact', {
          entity: o.entity, title: o.title, kind: o.kind ?? kind, ...body,
          ...(o.project ? { project: o.project } : {}), ...(o.folder ? { folder: o.folder } : {}), ...(o.tag ? { tags: o.tag } : {}), ...(o.message ? { message: o.message } : {}),
        }];
        break;
      }
      case 'update': {
        const id = need(pos[0], '<artifact_id>');
        if (o.remove && !o.partial) throw new Usage('--remove needs --partial');
        let body = {};
        if (pos[1] !== undefined || !o.remove) { // --partial --remove alone: nothing to send
          const src = need(pos[1], '<file|dir>');
          ({ body } = await readBody(src, (m) => stderr(`ag: ${m}\n`)));
          if (body.content !== undefined) {
            // --partial: one file replaces (or adds) the path with its own name, not the entry page.
            if (o.partial) body = { files: [{ path: path.basename(src), data: Buffer.from(body.content) }] };
            // A text file sent as content carries its own name, so a file artifact keeps the right name and type.
            else body.path = path.basename(src);
          }
        }
        call = ['update_artifact', {
          artifact_id: id, ...body, ...(o.partial ? { partial: true } : {}), ...(o.remove ? { remove: o.remove } : {}),
          ...(o.message ? { message: o.message } : {}), expected_version: int(o.expect, 'expect'),
        }];
        break;
      }
      case 'versions': call = ['list_versions', { artifact_id: need(pos[0], '<artifact_id>'), ...paging(o) }]; break;
      case 'diff': {
        const pn = (v, name) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Usage(`<${name}> must be a version number`); return n; };
        const from = pn(need(pos[1], '<from>'), 'from');
        const to = pos[2] === undefined ? undefined : pn(pos[2], 'to');
        if (to !== undefined && from >= to) throw new Usage('<from> must be older than <to>');
        call = ['diff_versions', { artifact_id: need(pos[0], '<artifact_id>'), from, to }];
        break;
      }
      case 'delete': call = ['delete_artifact', { artifact_id: need(pos[0], '<artifact_id>') }]; break;
      case 'restore':
        call = ['restore_version', { artifact_id: need(pos[0], '<artifact_id>'), version: int(need(pos[1], '<version>'), 'version'), expected_version: int(o.expect, 'expect') }];
        break;
      case 'get': call = ['get_artifact', { artifact_id: need(pos[0], '<artifact_id>'), version: int(o.version, 'version') }]; break;
      case 'read': call = ['read_artifact_file', { artifact_id: need(pos[0], '<artifact_id>'), path: need(pos[1], '<path>'), version: int(o.version, 'version'), offset: nonneg(o.offset, 'offset'), max_bytes: int(o['max-bytes'], 'max-bytes') }]; break;
      case 'comments': call = ['list_comments', { artifact_id: need(pos[0], '<artifact_id>'), version: int(o.version, 'version'), unresolved_only: o.unresolved, ...paging(o) }]; break;
      case 'comment': {
        if (o.quote !== undefined && o.region !== undefined) throw new Usage('use --quote or --region, not both');
        const pin = o.quote ?? o.region;
        if ((pin === undefined) !== (o.file === undefined)) throw new Usage('--quote/--region and --file go together');
        if (o.quote !== undefined && !o.quote.trim()) throw new Usage('--quote must not be empty (leave out --quote and --file for a comment on the whole page)');
        let region;
        if (o.region !== undefined) {
          const n = o.region.split(',').map((v) => Number(v.trim()));
          if (n.length !== 4 || n.some((v) => !Number.isFinite(v) || v < 0 || v > 1)) throw new Usage('--region is x,y,w,h as fractions 0-1 of the image (w,h = 0,0 for a point), e.g. 0.2,0.3,0.1,0.1');
          region = { x: n[0], y: n[1], w: n[2], h: n[3] };
        }
        call = ['add_comment', {
          artifact_id: need(pos[0], '<artifact_id>'), body: need(pos[1], '<body>'), version: int(o.version, 'version'),
          ...(o.quote ? { anchor: { file: o.file, quote: o.quote } } : region ? { anchor: { file: o.file, region } } : {}),
        }];
        break;
      }
      case 'reply': call = ['reply_comment', { comment_id: need(pos[0], '<comment_id>'), body: need(pos[1], '<body>') }]; break;
      case 'resolve':
        if (o.all) {
          if (o.reopen) throw new Usage('--all resolves; reopen threads one by one');
          call = ['resolve_comments', { artifact_id: need(pos[0], '<artifact_id>'), version: int(o.version, 'version') }];
        } else call = ['resolve_comment', { comment_id: need(pos[0], '<comment_id>'), resolved: !o.reopen }];
        break;
      case 'thread': call = ['get_comment', { comment_id: need(pos[0], '<comment_id>') }]; break;
      case 'edit-comment': call = ['edit_comment', { comment_id: need(pos[0], '<comment_id>'), body: need(pos[1], '<body>') }]; break;
      case 'delete-comment': call = ['delete_comment', { comment_id: need(pos[0], '<comment_id>') }]; break;
      case 'capabilities': call = ['capabilities', {}]; break;
      case 'inbox':
        if (o.status && !['pending', 'queued', 'claimed', 'done', 'canceled', 'all'].includes(o.status)) {
          throw new Usage('--status must be pending, queued, claimed, done, canceled or all');
        }
        call = ['list_dispatches', {
          ...(o.entity ? { entity: o.entity } : {}),
          ...(o.project ? { project: o.project } : {}),
          ...(o.artifact ? { artifact_id: o.artifact } : {}),
          ...(o.status ? { status: o.status } : {}),
          limit: int(o.limit, 'limit'),
        }];
        break;
      case 'claim':
        call = ['claim_dispatch', {
          ...(pos[0] ? { dispatch_id: pos[0] } : {}),
          ...(o.entity ? { entity: o.entity } : {}),
          ...(o.project ? { project: o.project } : {}),
          ...(o.artifact ? { artifact_id: o.artifact } : {}),
          lease_seconds: int(o.lease, 'lease'),
        }];
        break;
      case 'done':
        call = ['complete_dispatch', {
          dispatch_id: need(pos[0], '<dispatch_id>'),
          ...(o.message ? { summary: o.message } : {}),
          resolved_version: int(o.version, 'version'),
        }];
        break;
      case 'tags': {
        const type = need(pos[0], 'project|artifact');
        if (type !== 'project' && type !== 'artifact') throw new Usage('tags takes project or artifact');
        if (type === 'project') need(o.entity, '--entity');
        call = ['set_tags', { target_type: type, target: need(pos[1], '<target>'), ...(o.entity ? { entity: o.entity } : {}), tags: pos.slice(2) }];
        break;
      }
      case 'tools': call = null; break;
      default: throw new Usage(`unknown command: ${cmd}`);
    }

    if (call && (call[0] === 'publish_artifact' || call[0] === 'update_artifact')) {
      const args = call[1];
      const size = sizeOf(args);
      if ((o.staged || size > STAGED_OVER) && (args.files || args.content !== undefined)) { // a remove-only update has nothing to stage
        try {
          const out = await staged(await connection(o), args, call[0] === 'update_artifact');
          stdout(`${JSON.stringify(out, null, 2)}\n`);
          return 0;
        } catch (e) {
          // An older server without staged uploads: send it the usual way unless --staged was asked for.
          if (o.staged || !(e instanceof Failure) || !/Tool begin_upload not found|Unknown tool|-32602/.test(e.message)) throw e;
          stderr('ag: this server has no staged uploads; sending in one request\n');
        }
      }
    }
    if (cmd === 'read' && o.out) {
      // The whole file, chunk by chunk (one reply holds at most READ_CHUNK bytes), from --offset if given.
      const conn = await connection(o);
      const fh = await fs.open(o.out, 'w');
      let f;
      try {
        for (let at = call[1].offset ?? 0; ; at = f.next_offset) {
          f = await tool(conn, 'read_artifact_file', { ...call[1], offset: at, max_bytes: READ_CHUNK });
          await fh.write(Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8'));
          if (!f.truncated) break;
        }
      } finally {
        await fh.close();
      }
      stdout(`${JSON.stringify({ path: f.path, content_type: f.content_type, size: f.size, written: o.out })}\n`);
      return 0;
    }
    const rpc = call ? { method: 'tools/call', params: { name: call[0], arguments: wire(call[1]) } } : { method: 'tools/list', params: {} };
    const msg = await mcp(await connection(o), rpc);
    if (!call) {
      stdout(`${JSON.stringify(msg.result.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), null, 2)}\n`);
      return 0;
    }
    const raw = msg.result?.content?.[0]?.text ?? '';
    if (msg.result?.isError) throw new Failure(raw);
    hints(msg);
    const out = pretty(raw);
    stdout(out.endsWith('\n') ? out : `${out}\n`);
    return 0;
  } catch (e) {
    if (e instanceof Usage) {
      stderr(`ag: ${e.message}\nRun "ag help" for usage.\n`);
      return 2;
    }
    // Local file errors (EACCES, EISDIR, …) are the user's to fix: the message, not a stack trace.
    const local = e && typeof e.code === 'string' && typeof e.syscall === 'string';
    stderr(`ag: ${e instanceof Failure || local ? e.message : e.stack ?? e}\n`);
    return 1;
  }
}

const self = process.argv[1] && (() => { try { return pathToFileURL(realpathSync(process.argv[1])).href; } catch { return ''; } })();
if (self === import.meta.url) process.exitCode = await main(process.argv.slice(2));
