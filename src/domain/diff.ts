import { diffLines } from 'diff';
import { canFormat, formatPair } from '@/content/format';
import { contentUrl, mintContentToken } from '@/content/token';
import { getArtifact } from './artifacts';
import type { Actor, Ctx } from './ctx';
import { isTextPath } from './paths';

export type Hunk = { type: 'add' | 'del' | 'ctx'; lines: string[] } | { type: 'skip'; count: number };
export type FileDiff = {
  path: string;
  status: 'added' | 'removed' | 'changed' | 'same' | 'renamed';
  /** Renamed: the old path (same content, so no hunks). */
  fromPath?: string;
  /** Binary / image / too_large: size in bytes and the first 12 hex chars of the sha256, per existing side. */
  fromSize?: number;
  toSize?: number;
  fromSha?: string;
  toSha?: string;
  kind: 'text' | 'image' | 'binary' | 'too_large' | 'too_different';
  hunks?: Hunk[];
  fromSrc?: string;
  toSrc?: string;
  /** Text files: 'formatted' = both sides pretty-printed; 'unformattable' = format was asked but a side didn't parse or was too big. */
  formatting?: 'formatted' | 'unformattable';
};

const MAX_DIFF_BYTES = 1_048_576;
const CONTEXT = 3;
// Myers diff is O(N·D); cap D so a wholesale rewrite can't pin the event loop (observed: 54 s for two 20k-line files).
const MAX_EDIT_LENGTH = 5000;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

const toLines = (s: string) => {
  const l = s.split('\n');
  if (l[l.length - 1] === '') l.pop();
  return l;
};

/** Unified line hunks with unchanged runs trimmed to CONTEXT lines around changes. */
function lineHunks(a: string, b: string): Hunk[] | undefined {
  const parts = diffLines(a, b, { maxEditLength: MAX_EDIT_LENGTH });
  if (!parts) return undefined;
  const out: Hunk[] = [];
  parts.forEach((p, i) => {
    const lines = toLines(p.value);
    if (p.added) return void out.push({ type: 'add', lines });
    if (p.removed) return void out.push({ type: 'del', lines });
    const first = i === 0;
    const last = i === parts.length - 1;
    const head = first ? [] : lines.slice(0, CONTEXT);
    const tail = last ? [] : lines.slice(Math.max(head.length, lines.length - CONTEXT));
    const skipped = lines.length - head.length - tail.length;
    if (head.length) out.push({ type: 'ctx', lines: head });
    if (skipped > 0) out.push({ type: 'skip', count: skipped });
    if (tail.length) out.push({ type: 'ctx', lines: tail });
  });
  return out;
}

/** File-by-file comparison of two versions of one artifact (viewer+). Same sha → no diff work. */
export async function diffVersions(ctx: Ctx, actor: Actor, input: { artifactId: string; from: number; to: number; format?: boolean }): Promise<{ files: FileDiff[] }> {
  const a = await getArtifact(ctx, actor, { artifactId: input.artifactId, version: input.from });
  const b = await getArtifact(ctx, actor, { artifactId: input.artifactId, version: input.to });
  const src = (versionId: string) => {
    const token = mintContentToken(ctx.config.appSecret, { versionId, userId: actor.userId });
    return (path: string) => contentUrl(ctx.config, { versionId, token, path });
  };
  const fromSrc = src(a.version.id);
  const toSrc = src(b.version.id);
  const text = async (sha: string) => new TextDecoder().decode((await ctx.blobs.get(sha)) ?? new Uint8Array());

  const before = new Map(a.files.map((f) => [f.path, f]));
  const after = new Map(b.files.map((f) => [f.path, f]));
  // Renames: a removed path whose exact content reappears at an added path. One-to-one, in path order.
  const renamedFrom = new Map<string, string>();
  const added = [...after.values()].filter((f) => !before.has(f.path)).sort((p, q) => (p.path < q.path ? -1 : p.path > q.path ? 1 : 0)); // code-unit order, like every other path sort
  for (const r of [...before.values()].filter((f) => !after.has(f.path)).sort((p, q) => (p.path < q.path ? -1 : p.path > q.path ? 1 : 0))) {
    const to = added.find((f) => f.sha256 === r.sha256 && !renamedFrom.has(f.path));
    if (to) renamedFrom.set(to.path, r.path);
  }
  const renamedAway = new Set(renamedFrom.values());
  const paths = [...new Set([...before.keys(), ...after.keys()])].filter((p) => !renamedAway.has(p)).sort();

  const files: FileDiff[] = [];
  for (const path of paths) { // sequential: each text diff is CPU-bound
    files.push(await (async (): Promise<FileDiff> => {
    const oldPath = renamedFrom.get(path);
    const x = before.get(oldPath ?? path);
    const y = after.get(path);
    const status = oldPath ? 'renamed' : !x ? 'added' : !y ? 'removed' : x.sha256 === y.sha256 ? 'same' : 'changed';
    const kind = IMAGE.test(path) ? 'image' : !isTextPath(path) ? 'binary' : Math.max(x?.size ?? 0, y?.size ?? 0) > MAX_DIFF_BYTES ? 'too_large' : 'text';
    const d: FileDiff = { path, status, kind, ...(oldPath && { fromPath: oldPath }) };
    if (kind === 'image') {
      if (x) d.fromSrc = fromSrc(x.path);
      if (y) d.toSrc = toSrc(path);
    }
    if (kind !== 'text') {
      if (x) Object.assign(d, { fromSize: x.size, fromSha: x.sha256.slice(0, 12) });
      if (y) Object.assign(d, { toSize: y.size, toSha: y.sha256.slice(0, 12) });
    }
    if (kind === 'text' && status !== 'same' && status !== 'renamed') {
      let [ta, tb] = [x ? await text(x.sha256) : '', y ? await text(y.sha256) : ''];
      if (input.format && canFormat(path)) {
        const pair = formatPair(path, ta, tb);
        if (pair) [ta, tb] = pair;
        d.formatting = pair ? 'formatted' : 'unformattable';
      }
      const hunks = lineHunks(ta, tb);
      if (hunks) d.hunks = hunks;
      else d.kind = 'too_different';
    }
    return d;
    })());
  }
  return { files };
}
