#!/usr/bin/env node
// ag — ArtifactGate command line for agents that can't use MCP.
// One file, no dependencies, Node >= 18. It calls the same MCP tools as an MCP client
// (JSON-RPC over HTTP to <url>/mcp) with the same ag_… API token.
import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `ag — ArtifactGate CLI

Usage: ag <command> [args] [options]

  entities                                   Entities you can see
  projects <entity> [--tag t]... [--any]     Projects in an entity
  list <entity> [--project p] [--tag t]... [--any]
                                             Artifacts in an entity / project
  publish <file|dir> --entity e --title t [--project p] [--kind html|markdown]
          [--tag t]... [-m message]          Publish a new artifact
  update <artifact_id> <file|dir> [-m message]
                                             Publish a new version
  get <artifact_id> [--version n]            Metadata, files and entry text
  read <artifact_id> <path> [--version n] [--out file]
                                             Read one file (--out writes raw bytes)
  comments <artifact_id> [--unresolved] [--version n]
                                             Review threads
  comment <artifact_id> <body> [--quote text --file path] [--version n]
                                             Start a thread (optionally pinned to a quote)
  reply <comment_id> <body>                  Reply to a thread
  resolve <comment_id> [--reopen]            Resolve (or reopen) a thread
  tags project <slug> --entity e [tag...]    Replace a project's tags ([] clears)
  tags artifact <artifact_id> [tag...]       Replace an artifact's tags
  tools                                      Raw MCP tool list

Connection: --url/--token, else AG_URL/AG_TOKEN, else ~/.config/artifactgate/config.json
({"url": "https://ag.example.com", "token": "ag_…"}).
Output is JSON on stdout. Exit codes: 0 ok, 1 server/tool error, 2 usage error.
Publishing a directory skips dotfiles and node_modules.`;

const OPTIONS = {
  url: { type: 'string' }, token: { type: 'string' },
  entity: { type: 'string' }, project: { type: 'string' }, title: { type: 'string' }, kind: { type: 'string' },
  tag: { type: 'string', multiple: true }, any: { type: 'boolean' },
  message: { type: 'string', short: 'm' }, version: { type: 'string' }, out: { type: 'string' },
  unresolved: { type: 'boolean' }, quote: { type: 'string' }, file: { type: 'string' }, reopen: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};
const TEXT = /\.(html|htm|md|css|js|json|svg|txt)$/i; // same list as src/domain/paths.ts isTextPath

class Usage extends Error {}
class Failure extends Error {}

async function defaultReadConfig(env) {
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  try {
    return JSON.parse(await fs.readFile(path.join(base, 'artifactgate', 'config.json'), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Usage(`cannot read ~/.config/artifactgate/config.json: ${e.message}`);
  }
}

async function walk(root, rel = '') {
  const out = [];
  for (const d of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    if (d.name.startsWith('.') || d.name === 'node_modules') continue;
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...(await walk(root, r)));
    else if (d.isFile()) out.push(r);
  }
  return out;
}

/** A file becomes `content`; a directory becomes `files[]` (text as utf8, everything else base64). */
async function readBody(p) {
  const st = await fs.stat(p).catch(() => { throw new Usage(`no such file or directory: ${p}`); });
  if (!st.isDirectory()) return { kind: /\.(md|markdown)$/i.test(p) ? 'markdown' : 'html', body: { content: await fs.readFile(p, 'utf8') } };
  const names = await walk(p);
  const files = await Promise.all(names.map(async (n) => {
    const bytes = await fs.readFile(path.join(p, n));
    return TEXT.test(n) ? { path: n, content: bytes.toString('utf8'), encoding: 'utf8' } : { path: n, content: bytes.toString('base64'), encoding: 'base64' };
  }));
  return { kind: names.includes('index.md') && !names.includes('index.html') ? 'markdown' : 'html', body: { files } };
}

const int = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Usage(`--${name} must be a positive integer`);
  return n;
};
const need = (v, what) => {
  if (!v) throw new Usage(`missing ${what}`);
  return v;
};
const tagFilter = (o) => ({ ...(o.tag ? { tags: o.tag } : {}), ...(o.any ? { match: 'any' } : {}) });

export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  const doFetch = io.fetch ?? globalThis.fetch;
  const readConfig = io.readConfig ?? (() => defaultReadConfig(env));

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

    // Build the tool call first so usage errors never touch the network.
    let call;
    switch (cmd) {
      case 'entities': call = ['list_entities', {}]; break;
      case 'projects': call = ['list_projects', { entity: need(pos[0], '<entity>'), ...tagFilter(o) }]; break;
      case 'list': call = ['list_artifacts', { entity: need(pos[0], '<entity>'), ...(o.project ? { project: o.project } : {}), ...tagFilter(o) }]; break;
      case 'publish': {
        const src = need(pos[0], '<file|dir>');
        need(o.entity, '--entity');
        need(o.title, '--title');
        if (o.kind && o.kind !== 'html' && o.kind !== 'markdown') throw new Usage('--kind must be html or markdown');
        const { kind, body } = await readBody(src);
        call = ['publish_artifact', {
          entity: o.entity, title: o.title, kind: o.kind ?? kind, ...body,
          ...(o.project ? { project: o.project } : {}), ...(o.tag ? { tags: o.tag } : {}), ...(o.message ? { message: o.message } : {}),
        }];
        break;
      }
      case 'update': {
        const id = need(pos[0], '<artifact_id>');
        const { body } = await readBody(need(pos[1], '<file|dir>'));
        call = ['update_artifact', { artifact_id: id, ...body, ...(o.message ? { message: o.message } : {}) }];
        break;
      }
      case 'get': call = ['get_artifact', { artifact_id: need(pos[0], '<artifact_id>'), version: int(o.version, 'version') }]; break;
      case 'read': call = ['read_artifact_file', { artifact_id: need(pos[0], '<artifact_id>'), path: need(pos[1], '<path>'), version: int(o.version, 'version') }]; break;
      case 'comments': call = ['list_comments', { artifact_id: need(pos[0], '<artifact_id>'), version: int(o.version, 'version'), unresolved_only: o.unresolved }]; break;
      case 'comment': {
        if ((o.quote === undefined) !== (o.file === undefined)) throw new Usage('--quote and --file go together');
        call = ['add_comment', {
          artifact_id: need(pos[0], '<artifact_id>'), body: need(pos[1], '<body>'), version: int(o.version, 'version'),
          ...(o.quote ? { anchor: { file: o.file, quote: o.quote } } : {}),
        }];
        break;
      }
      case 'reply': call = ['reply_comment', { comment_id: need(pos[0], '<comment_id>'), body: need(pos[1], '<body>') }]; break;
      case 'resolve': call = ['resolve_comment', { comment_id: need(pos[0], '<comment_id>'), resolved: !o.reopen }]; break;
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

    const cfg = await readConfig();
    const url = (o.url ?? env.AG_URL ?? cfg.url ?? '').replace(/\/+$/, '');
    const token = o.token ?? env.AG_TOKEN ?? cfg.token;
    if (!url || !token) throw new Usage('no server configured: set AG_URL and AG_TOKEN (or ~/.config/artifactgate/config.json)');

    const rpc = call ? { method: 'tools/call', params: { name: call[0], arguments: call[1] } } : { method: 'tools/list', params: {} };
    let res;
    try {
      res = await doFetch(`${url}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...rpc }),
      });
    } catch (e) {
      throw new Failure(`cannot reach ${url}: ${e.cause?.message ?? e.message}`);
    }
    if (res.status === 401) throw new Failure('unauthorized: the server rejected the token (check AG_TOKEN; it may be revoked or expired)');
    if (res.status === 413) throw new Failure('request body too large: the server limits upload size (MAX_UPLOAD_BYTES)');
    const text = await res.text();
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      throw new Failure(`HTTP ${res.status} from ${url}/mcp: ${text.slice(0, 200)}`);
    }
    if (msg.error) throw new Failure(`mcp error ${msg.error.code}: ${msg.error.message}`);
    if (!call) {
      stdout(`${JSON.stringify(msg.result.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), null, 2)}\n`);
      return 0;
    }
    const out = msg.result?.content?.[0]?.text ?? '';
    if (msg.result?.isError) throw new Failure(out);

    if (cmd === 'read' && o.out) {
      const f = JSON.parse(out);
      await fs.writeFile(o.out, Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8'));
      stdout(`${JSON.stringify({ path: f.path, content_type: f.content_type, written: o.out })}\n`);
      return 0;
    }
    stdout(out.endsWith('\n') ? out : `${out}\n`);
    return 0;
  } catch (e) {
    if (e instanceof Usage) {
      stderr(`ag: ${e.message}\nRun "ag help" for usage.\n`);
      return 2;
    }
    stderr(`ag: ${e instanceof Failure ? e.message : e.stack ?? e}\n`);
    return 1;
  }
}

const self = process.argv[1] && (() => { try { return pathToFileURL(realpathSync(process.argv[1])).href; } catch { return ''; } })();
if (self === import.meta.url) process.exitCode = await main(process.argv.slice(2));
