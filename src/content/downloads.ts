import fs from 'node:fs/promises';
import path from 'node:path';

// Fixed allowlist: the name never touches the filesystem path. Read from the app folder like src/content/vendor.ts.
const FILES: Record<string, { file: string; contentType: string }> = {
  'ag.mjs': { file: path.join(process.cwd(), 'cli', 'ag.mjs'), contentType: 'text/javascript; charset=utf-8' },
  'SKILL.md': { file: path.join(process.cwd(), 'skills', 'artifactgate', 'SKILL.md'), contentType: 'text/markdown; charset=utf-8' },
};

/** The `ag` CLI or the agent skill for signed-in users without repo access; null for anything else. */
export async function downloadFile(name: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const f = Object.hasOwn(FILES, name) ? FILES[name] : undefined;
  if (!f) return null;
  return { bytes: await fs.readFile(f.file), contentType: f.contentType };
}

/**
 * The versions of the `ag` CLI and the skill this server ships, read from the files themselves (`export const VERSION`
 * in ag.mjs, `metadata.version` in SKILL.md's front matter) so there is one source. Files are fixed for the process
 * lifetime: read once. null = the file or its version line is missing.
 */
let versions: Promise<{ ag: string | null; skill: string | null }> | undefined;
export function clientVersions(): Promise<{ ag: string | null; skill: string | null }> {
  versions ??= Promise.all([
    fs.readFile(FILES['ag.mjs'].file, 'utf8').then((t) => /^export const VERSION = '([^']+)';$/m.exec(t)?.[1] ?? null, () => null),
    fs.readFile(FILES['SKILL.md'].file, 'utf8').then((t) => /^---\n[\s\S]*?^ {2}version: "([^"]+)"$[\s\S]*?^---$/m.exec(t)?.[1] ?? null, () => null),
  ]).then(([ag, skill]) => ({ ag, skill }));
  return versions;
}
