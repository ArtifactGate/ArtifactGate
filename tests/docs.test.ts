import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// The User and Admin guides are published into the app as one artifact each, so links must stay inside their folder.
const ROOT = path.resolve(__dirname, '..', 'docs');
const DOWNLOADS = new Set(['../../cli/ag.mjs', '../../skills/artifactgate/SKILL.md', '../../skills/artifactgate']);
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

describe('configuration docs', () => {
  const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');
  const src = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? src(path.join(dir, d.name)) : /\.tsx?$/.test(d.name) ? [path.join(dir, d.name)] : []);
  // Names the app reads: config.ts (env.X, or 'X' passed to its readers, which also accept X_FILE) + process.env.X anywhere in src.
  const config = read('src/config.ts');
  const code = new Set([
    ...[...config.matchAll(/env\.([A-Z][A-Z0-9_]+)|'([A-Z][A-Z0-9]*_[A-Z0-9_]+)'/g)].map((m) => m[1] ?? m[2]),
    ...src(path.resolve(__dirname, '..', 'src')).flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1])),
  ].filter((n) => n !== 'NODE_ENV' && !n.startsWith('NEXT_')));
  const documented = new Set([...read('docs/admin/configuration.md').matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1]));
  // `.env.example` names, set or commented out (`# NAME=`); `NAME_FILE` forms count as NAME.
  const example = [...read('.env.example').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1].replace(/_FILE$/, ''));

  it('documents every variable the app reads', () => {
    expect(code.size).toBeGreaterThan(20);
    expect([...code].filter((n) => !documented.has(n))).toEqual([]);
  });

  it('.env.example only lists variables the app reads', () => {
    expect(example.length).toBeGreaterThan(20);
    expect(example.filter((n) => !code.has(n))).toEqual([]);
  });
});
