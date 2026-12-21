import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { downloadFile } from '@/content/downloads';
import { GET } from '@/app/downloads/[file]/route';

const hasPython = (() => { try { execFileSync('python3', ['--version']); return true; } catch { return false; } })();
// Every entry's name and content (base64), plus Python's own integrity check.
const PY = 'import base64,json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps({n: base64.b64encode(z.read(n)).decode() for n in z.namelist()}))';

describe('downloadFile', () => {
  it('serves the CLI and the skill from the app folder', async () => {
    const cli = await downloadFile('ag.mjs');
    expect(cli?.contentType).toBe('text/javascript; charset=utf-8');
    expect(Buffer.from(cli!.bytes).equals(fs.readFileSync('cli/ag.mjs'))).toBe(true);
    const skill = await downloadFile('SKILL.md');
    expect(skill?.contentType).toBe('text/markdown; charset=utf-8');
    expect(Buffer.from(skill!.bytes).equals(fs.readFileSync('skills/artifactgate/SKILL.md'))).toBe(true);
  });

  it.skipIf(!hasPython)('packs both into a .skill: the skill folder at the top, ag.mjs as its script', async () => {
    const pkg = await downloadFile('artifactgate.skill');
    expect(pkg?.contentType).toBe('application/zip');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-skill-'));
    try {
      const f = path.join(dir, 'artifactgate.skill');
      fs.writeFileSync(f, pkg!.bytes);
      const entries = JSON.parse(execFileSync('python3', ['-I', '-c', PY, f]).toString()) as Record<string, string>;
      expect(Object.keys(entries)).toEqual(['artifactgate/SKILL.md', 'artifactgate/scripts/ag.mjs']);
      expect(Buffer.from(entries['artifactgate/SKILL.md'], 'base64').equals(fs.readFileSync('skills/artifactgate/SKILL.md'))).toBe(true);
      expect(Buffer.from(entries['artifactgate/scripts/ag.mjs'], 'base64').equals(fs.readFileSync('cli/ag.mjs'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  it('serves nothing else', async () => {
    for (const name of ['../../package.json', 'x', '.env', 'ag.mjs/../.env', 'skill.md', 'artifactgate', 'toString', '__proto__']) expect(await downloadFile(name)).toBeNull();
  });
});

describe('GET /downloads/<file>', () => {
  const get = (file: string) => GET(new Request(`http://localhost:3000/downloads/${file}`), { params: Promise.resolve({ file }) });

  it('needs no sign-in', async () => {
    for (const file of ['ag.mjs', 'SKILL.md', 'artifactgate.skill']) {
      const res = await get(file);
      expect(res.status, file).toBe(200);
      expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${file}"`);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    }
    expect(Buffer.from(await (await get('artifactgate.skill')).arrayBuffer()).subarray(0, 4).toString('hex')).toBe('504b0304');
  });

  it('404s anything off the list', async () => {
    expect((await get('.env')).status).toBe(404);
  });
});
