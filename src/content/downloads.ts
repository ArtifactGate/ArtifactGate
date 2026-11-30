import fs from 'node:fs/promises';
import path from 'node:path';
import { zip } from '@/content/zip';

// Fixed allowlist: the name never touches the filesystem path. Read from the app folder like src/content/vendor.ts.
const AG = path.join(process.cwd(), 'cli', 'ag.mjs');
const SKILL = path.join(process.cwd(), 'skills', 'artifactgate', 'SKILL.md');
// Fixed so the package's bytes only change when its files do.
const PACKAGE_MTIME = new Date(2026, 0, 1);

/** The skill's name (SKILL.md front matter `name`): its folder in the package and its path over MCP. */
export const SKILL_NAME = 'artifactgate';

/**
 * The files of the skill, relative to its folder: SKILL.md and the `ag` CLI as a bundled script. One source for the
 * `.skill` package and the MCP Skills extension (src/mcp/skills.ts).
 */
export const SKILL_FILES = [
  { path: 'SKILL.md', mimeType: 'text/markdown', read: () => fs.readFile(SKILL) },
  { path: 'scripts/ag.mjs', mimeType: 'text/javascript', read: () => fs.readFile(AG) },
] as const; // a fixed path per file: the build traces fs reads, a dynamic one would ship the whole project
export type SkillFile = { path: string; mimeType: string; bytes: Uint8Array };

/** SKILL_FILES with their bytes. Files are fixed for the process lifetime: read once. */
let files: Promise<SkillFile[]> | undefined;
export function skillFiles(): Promise<SkillFile[]> {
  files ??= Promise.all(SKILL_FILES.map(async ({ path, mimeType, read }) => ({ path, mimeType, bytes: await read() })))
    .catch((e) => { files = undefined; throw e; });
  return files;
}

/** The `.skill` package Claude apps install: a zip with the skill's folder at the top. Built once. */
let skillPackage: Promise<Uint8Array> | undefined;
function buildSkillPackage(): Promise<Uint8Array> {
  skillPackage ??= skillFiles()
    .then((fs) => zip(fs.map((f) => ({ path: `${SKILL_NAME}/${f.path}`, bytes: f.bytes, mtime: PACKAGE_MTIME }))))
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
