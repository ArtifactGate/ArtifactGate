import { getArtifact, listVersions } from '@/domain/artifacts';
import type { Actor, Ctx } from '@/domain/ctx';

/**
 * An artifact's whole history as a `git fast-import` stream: one commit per version on `refs/heads/main` (author =
 * the publisher's name, date = publish time, message = the version note plus an `ArtifactGate-Version: N` trailer),
 * a lightweight tag `vN` per version, and each distinct file content sent once (marks). Each commit lists its full
 * file set (`deleteall` + `M`), so renames and removals come out exactly. Authors carry an empty email (`<>`): an
 * export must not reveal addresses the viewer can't otherwise see. viewer+ (checked here, before any byte).
 */
export async function gitExport(ctx: Ctx, actor: Actor, artifactId: string): Promise<{ versions: number; stream: ReadableStream<Uint8Array> }> {
  await getArtifact(ctx, actor, { artifactId }); // NotFound for missing, deleted or hidden
  const versions = (await listVersions(ctx, actor, { artifactId })).reverse(); // oldest first
  const files = await ctx.db.selectFrom('version_files as f').innerJoin('versions as v', 'v.id', 'f.version_id')
    .select(['v.number', 'f.path', 'f.blob_sha256']).where('v.artifact_id', '=', artifactId).orderBy('v.number').orderBy('f.path').execute();
  const byVersion = new Map<number, { path: string; sha: string }[]>();
  for (const f of files) byVersion.set(Number(f.number), [...(byVersion.get(Number(f.number)) ?? []), { path: f.path, sha: f.blob_sha256 }]);

  const enc = new TextEncoder();
  async function* chunks(): AsyncGenerator<Uint8Array> {
    yield enc.encode('feature done\n');
    const marks = new Map<string, number>();
    let next = 1;
    let parent: number | null = null;
    for (const v of versions) {
      const vf = byVersion.get(v.number) ?? [];
      for (const f of vf) {
        if (marks.has(f.sha)) continue;
        const bytes = await ctx.blobs.get(f.sha);
        if (!bytes) throw new Error(`stored file ${f.sha} is missing: run admin check`);
        marks.set(f.sha, next++);
        yield enc.encode(`blob\nmark :${marks.get(f.sha)}\ndata ${bytes.byteLength}\n`);
        yield bytes;
        yield enc.encode('\n');
      }
      const mark = next++;
      const who = `${personName(v.author)} <> ${Math.floor(Date.parse(v.created_at) / 1000)} +0000`;
      const message = `${v.message?.trim() || `v${v.number}`}\n\nArtifactGate-Version: ${v.number}\n`;
      // `data <n>` is followed by exactly n bytes of message (which ends in a newline), then the commit's other lines.
      let commit = `commit refs/heads/main\nmark :${mark}\nauthor ${who}\ncommitter ${who}\ndata ${enc.encode(message).byteLength}\n${message}`;
      if (parent) commit += `from :${parent}\n`;
      commit += 'deleteall\n';
      for (const f of vf) commit += `M 100644 :${marks.get(f.sha)} ${quotePath(f.path)}\n`;
      commit += `\nreset refs/tags/v${v.number}\nfrom :${mark}\n\n`;
      yield enc.encode(commit);
      parent = mark;
    }
    yield enc.encode('done\n');
  }

  const it = chunks();
  return {
    versions: versions.length,
    stream: new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await it.next();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (e) {
          ctx.log.error({ err: e, artifactId }, 'git export failed mid-stream');
          controller.error(e);
        }
      },
      async cancel() { await it.return(undefined); },
    }),
  };
}

/** A name git accepts between `author ` and ` <`: no angle brackets or line breaks. */
const personName = (name: string) => name.replace(/[<>\r\n]/g, '').trim() || 'unknown';

/**
 * fast-import's C-style quoted path: always quoted, so spaces and a leading `"` are safe. Stored paths never hold
 * control characters or backslashes (checkFilePath), so only `"` needs escaping; UTF-8 passes through as bytes.
 */
const quotePath = (p: string) => `"${p.replaceAll('"', '\\"')}"`;
