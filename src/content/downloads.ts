import fs from 'node:fs/promises';
import path from 'node:path';
import { zip } from '@/content/zip';

// Fixed allowlist: the name never touches the filesystem path. Read from the app folder like src/content/vendor.ts.
const AG = path.join(process.cwd(), 'cli', 'ag.mjs');
const SKILL = path.join(process.cwd(), 'skills', 'artifactgate', 'SKILL.md');
// Fixed so the package's bytes only change when its files do.
const PACKAGE_MTIME = new Date(2026, 0, 1);

/**
 * The `.skill` package Claude apps install: a zip with the skill's folder at the top, the `ag` CLI as a bundled
 * script. Files are fixed for the process lifetime: built once.
 */
let skillPackage: Promise<Uint8Array> | undefined;
function buildSkillPackage(): Promise<Uint8Array> {
  skillPackage ??= Promise.all([fs.readFile(SKILL), fs.readFile(AG)])
    .then(([skill, ag]) => zip([
      { path: 'artifactgate/SKILL.md', bytes: skill, mtime: PACKAGE_MTIME },
      { path: 'artifactgate/scripts/ag.mjs', bytes: ag, mtime: PACKAGE_MTIME },
    ]))
    .catch((e) => { skillPackage = undefined; throw e; });
  return skillPackage;
}

const FILES: Record<string, { read: () => Promise<Uint8Array>; contentType: string }> = {
  'ag.mjs': { read: () => fs.readFile(AG), contentType: 'text/javascript; charset=utf-8' },
  'SKILL.md': { read: () => fs.readFile(SKILL), contentType: 'text/markdown; charset=utf-8' },
  'artifactgate.skill': { read: buildSkillPackage, contentType: 'application/zip' },
};

/** The `ag` CLI, the agent skill, or both as a `.skill` package (public: nothing in them is secret); null for anything else. */
export async function downloadFile(name: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const f = Object.hasOwn(FILES, name) ? FILES[name] : undefined;
  if (!f) return null;
  return { bytes: await f.read(), contentType: f.contentType };
}

/**
 * The versions of the `ag` CLI and the skill this server ships, read from the files themselves (`export const VERSION`
 * in ag.mjs, `metadata.version` in SKILL.md's front matter) so there is one source. Files are fixed for the process
 * lifetime: read once. null = the file or its version line is missing.
 */
let versions: Promise<{ ag: string | null; skill: string | null }> | undefined;
export function clientVersions(): Promise<{ ag: string | null; skill: string | null }> {
  versions ??= Promise.all([
    fs.readFile(AG, 'utf8').then((t) => /^export const VERSION = '([^']+)';$/m.exec(t)?.[1] ?? null, () => null),
    fs.readFile(SKILL, 'utf8').then((t) => /^---\n[\s\S]*?^ {2}version: "([^"]+)"$[\s\S]*?^---$/m.exec(t)?.[1] ?? null, () => null),
  ]).then(([ag, skill]) => ({ ag, skill }));
  return versions;
}
