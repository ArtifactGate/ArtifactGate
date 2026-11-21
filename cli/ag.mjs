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
  search <query> [--entity e] [--limit n]    Search titles and artifact content
  projects <entity> [--tag t]... [--any] [--archived]
                                             Projects in an entity (--archived: include archived)
  project create <entity> <name>             Create a project (you own it)
  project rename <entity> <project> <name>   Rename a project (slug and links stay)
  project archive|unarchive <entity> <project>
                                             Archived = hidden, no new artifacts or versions
  list <entity> [--project p] [--tag t]... [--any]
                                             Artifacts in an entity / project
  publish <file|dir> --entity e --title t [--project p] [--kind html|markdown|file]
          [--tag t]... [-m message]          Publish a new artifact
  update <artifact_id> <file|dir> [-m message] [--expect n]
                                             Publish a new version (--expect: refuse unless
                                             vn is still the latest)
  versions <artifact_id>                     Every version, newest first
  diff <artifact_id> <from> [to]             What changed between versions (to: latest)
  delete <artifact_id>                       Delete (restorable for 30 days)
  restore <artifact_id> <version> [--expect n]
                                             Make an old version current (as a new version)
  get <artifact_id> [--version n]            Metadata, files and entry text
  read <artifact_id> <path> [--version n] [--out file]
                                             Read one file (--out writes raw bytes)
  comments <artifact_id> [--unresolved] [--version n]
                                             Review threads
  comment <artifact_id> <body> [--quote text | --region x,y,w,h] [--file path] [--version n]
                                             Start a thread (optionally pinned to a quote)
  reply <comment_id> <body>                  Reply to a thread
  resolve <comment_id> [--reopen]            Resolve (or reopen) a thread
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

Connection: --url/--token, else AG_URL/AG_TOKEN, else ~/.config/artifactgate/config.json
({"url": "https://ag.example.com", "token": "ag_…"}).
Output is JSON on stdout. Exit codes: 0 ok, 1 server/tool error, 2 usage error.
A single file must be UTF-8 .html/.md/.txt; a directory is sent whole (dotfiles and node_modules skipped).`;

const OPTIONS = {
  url: { type: 'string' }, token: { type: 'string' },
  entity: { type: 'string' }, project: { type: 'string' }, title: { type: 'string' }, kind: { type: 'string' },
  tag: { type: 'string', multiple: true }, any: { type: 'boolean' },
  message: { type: 'string', short: 'm' }, version: { type: 'string' }, out: { type: 'string' }, expect: { type: 'string' },
  unresolved: { type: 'boolean' }, quote: { type: 'string' }, region: { type: 'string' }, file: { type: 'string' }, reopen: { type: 'boolean' },
  artifact: { type: 'string' }, status: { type: 'string' }, lease: { type: 'string' },
  limit: { type: 'string' }, archived: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
};
const SINGLE = /\.(html|htm|md|markdown|txt)$/i; // files that can be a whole artifact on their own

class Usage extends Error {}
class Failure extends Error {}

async function defaultReadConfig(env) {
  const file = path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'artifactgate', 'config.json');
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
 * artifact; a directory becomes `files[]`. Bytes travel as base64 so they are stored exactly.
 */
async function readBody(p, warn = () => {}) {
  const st = await fs.stat(p).catch(() => { throw new Usage(`no such file or directory: ${p}`); });
  if (!st.isDirectory()) {
    if (!SINGLE.test(p)) {
      return { kind: 'file', body: { files: [{ path: path.basename(p), content: (await fs.readFile(p)).toString('base64'), encoding: 'base64' }] } };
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
  const files = await Promise.all(names.map(async (n) => ({ path: n, content: (await fs.readFile(path.join(p, n))).toString('base64'), encoding: 'base64' })));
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
      case 'search': call = ['search', { query: need(pos[0], '<query>'), ...(o.entity ? { entity: o.entity } : {}), limit: int(o.limit, 'limit') }]; break;
      case 'projects': call = ['list_projects', { entity: need(pos[0], '<entity>'), ...tagFilter(o), ...(o.archived ? { include_archived: true } : {}) }]; break;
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
      case 'list': call = ['list_artifacts', { entity: need(pos[0], '<entity>'), ...(o.project ? { project: o.project } : {}), ...tagFilter(o) }]; break;
      case 'publish': {
        const src = need(pos[0], '<file|dir>');
        need(o.entity, '--entity');
        need(o.title, '--title');
        if (o.kind && o.kind !== 'html' && o.kind !== 'markdown' && o.kind !== 'file') throw new Usage('--kind must be html, markdown or file');
        let { kind, body } = await readBody(src, (m) => stderr(`ag: ${m}\n`));
        if (o.kind === 'file' && body.content !== undefined) { // e.g. a .txt or .html kept as a file, not a page
          body = { files: [{ path: path.basename(src), content: Buffer.from(body.content).toString('base64'), encoding: 'base64' }] };
          kind = 'file';
        }
        call = ['publish_artifact', {
          entity: o.entity, title: o.title, kind: o.kind ?? kind, ...body,
          ...(o.project ? { project: o.project } : {}), ...(o.tag ? { tags: o.tag } : {}), ...(o.message ? { message: o.message } : {}),
        }];
        break;
      }
      case 'update': {
        const id = need(pos[0], '<artifact_id>');
        const src = need(pos[1], '<file|dir>');
        const { body } = await readBody(src, (m) => stderr(`ag: ${m}\n`));
        // A text file sent as content carries its own name, so a file artifact keeps the right name and type.
        if (body.content !== undefined) body.path = path.basename(src);
        call = ['update_artifact', { artifact_id: id, ...body, ...(o.message ? { message: o.message } : {}), expected_version: int(o.expect, 'expect') }];
        break;
      }
      case 'versions': call = ['list_versions', { artifact_id: need(pos[0], '<artifact_id>') }]; break;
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
      case 'read': call = ['read_artifact_file', { artifact_id: need(pos[0], '<artifact_id>'), path: need(pos[1], '<path>'), version: int(o.version, 'version') }]; break;
      case 'comments': call = ['list_comments', { artifact_id: need(pos[0], '<artifact_id>'), version: int(o.version, 'version'), unresolved_only: o.unresolved }]; break;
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
      case 'resolve': call = ['resolve_comment', { comment_id: need(pos[0], '<comment_id>'), resolved: !o.reopen }]; break;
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

    let url = o.url ?? env.AG_URL;
    let token = o.token ?? env.AG_TOKEN;
    if (!url || !token) { // config file only when needed: a broken one shouldn't block env users
      const cfg = await readConfig();
      url ??= cfg.url;
      token ??= cfg.token;
    }
    if (!url || !token) throw new Usage('no server configured: set AG_URL and AG_TOKEN (or ~/.config/artifactgate/config.json)');
    url = String(url).replace(/\/+$/, '');
    // A bad header value makes fetch throw with the whole header in the message: check first, never echo it.
    if (typeof token !== 'string' || !/^[\x21-\x7e]+$/.test(token)) throw new Usage('token contains invalid characters (check for line breaks or quotes)');

    const rpc = call ? { method: 'tools/call', params: { name: call[0], arguments: call[1] } } : { method: 'tools/list', params: {} };
    let res;
    try {
      res = await doFetch(`${url}/mcp`, {
        method: 'POST',
        redirect: 'error', // never resend the token elsewhere; a POST can't survive a redirect anyway
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...rpc }),
      });
    } catch (e) {
      throw new Failure(`cannot reach ${url}/mcp: ${e.cause?.code ?? e.cause?.message ?? e.message} (redirects are not followed: set AG_URL to the final https URL)`);
    }
    if (res.status === 401) throw new Failure('unauthorized: the server rejected the token (check AG_TOKEN; it may be revoked or expired)');
    if (res.status === 429) throw new Failure(`rate limited by the server: try again in ${res.headers.get('retry-after') ?? 'a few'} s`);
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
    // Local file errors (EACCES, EISDIR, …) are the user's to fix: the message, not a stack trace.
    const local = e && typeof e.code === 'string' && typeof e.syscall === 'string';
    stderr(`ag: ${e instanceof Failure || local ? e.message : e.stack ?? e}\n`);
    return 1;
  }
}

const self = process.argv[1] && (() => { try { return pathToFileURL(realpathSync(process.argv[1])).href; } catch { return ''; } })();
if (self === import.meta.url) process.exitCode = await main(process.argv.slice(2));
