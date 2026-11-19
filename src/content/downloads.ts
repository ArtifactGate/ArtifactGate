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
