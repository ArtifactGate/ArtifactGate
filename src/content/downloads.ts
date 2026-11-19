import fs from 'node:fs/promises';
import path from 'node:path';

// Fixed allowlist: the name never touches the filesystem path. Read from the app folder like src/content/vendor.ts.
const FILES: Record<string, { file: string; contentType: string }> = {
  'ag.mjs': { file: 'cli/ag.mjs', contentType: 'text/javascript; charset=utf-8' },
  'SKILL.md': { file: 'skills/artifactgate/SKILL.md', contentType: 'text/markdown; charset=utf-8' },
};

/** The `ag` CLI or the agent skill for signed-in users without repo access; null for anything else. */
export async function downloadFile(name: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const f = Object.hasOwn(FILES, name) ? FILES[name] : undefined;
  if (!f) return null;
  return { bytes: await fs.readFile(path.join(process.cwd(), f.file)), contentType: f.contentType };
}
