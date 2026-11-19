import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// The User and Admin guides are published into the app as one artifact each, so links must stay inside their folder.
const ROOT = path.resolve(__dirname, '..', 'docs');
const DOWNLOADS = new Set(['../../cli/ag.mjs', '../../skills/artifactgate/SKILL.md']);
const slug = (h: string) => h.replace(/`/g, '').trim().toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-');

function mdFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? mdFiles(path.join(dir, d.name)) : d.name.endsWith('.md') ? [path.join(dir, d.name)] : []);
}

describe.each(['user', 'admin'])('docs/%s', (guide) => {
  const dir = path.join(ROOT, guide);

  it('has an index.md entry page', () => {
    expect(fs.existsSync(path.join(dir, 'index.md'))).toBe(true);
  });

  it('only links inside the guide (plus the allowed downloads in the user guide)', () => {
    const problems: string[] = [];
    for (const file of mdFiles(dir)) {
      const text = fs.readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
      for (const [, href] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?:|mailto:)/.test(href)) continue;
        if (guide === 'user' && DOWNLOADS.has(href)) continue;
        const [p, anchor] = href.split('#');
        const target = p ? path.resolve(path.dirname(file), p) : file;
        const rel = path.relative(dir, target);
        if (rel.startsWith('..')) { problems.push(`${path.relative(ROOT, file)}: leaves the guide: ${href}`); continue; }
        if (!fs.existsSync(target)) { problems.push(`${path.relative(ROOT, file)}: missing ${href}`); continue; }
        if (anchor) {
          const heads = [...fs.readFileSync(target, 'utf8').matchAll(/^#+ (.*)$/gm)].map((m) => slug(m[1]));
          if (!heads.includes(anchor)) problems.push(`${path.relative(ROOT, file)}: bad anchor ${href}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
