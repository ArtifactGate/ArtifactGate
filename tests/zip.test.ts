import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zip } from '@/content/zip';

const has = (cmd: string, arg: string) => { try { execFileSync(cmd, [arg]); return true; } catch { return false; } };
// unzip -t checks integrity; Python's zipfile reads names (macOS unzip 6.0 mangles UTF-8 names when listing).
const tools = has('unzip', '-v') && has('python3', '--version');
const PY = 'import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({"names": z.namelist(), "css": z.read("assets/a.css").decode()}))';
const enc = (s: string) => new TextEncoder().encode(s);

describe('zip', () => {
  it.skipIf(!tools)('writes an archive unzip accepts, keeping folders and UTF-8 names', () => {
    const css = enc('a{color:red}\n'.repeat(50));
    const bytes = zip([
      { path: 'index.html', bytes: enc('<h1>hi</h1>') },
      { path: 'assets/a.css', bytes: css },
      { path: 'ünï.md', bytes: enc('# ü') },
      { path: 'empty.txt', bytes: new Uint8Array() },
    ]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-zip-'));
    const f = path.join(dir, 't.zip');
    fs.writeFileSync(f, bytes);
    execFileSync('unzip', ['-t', f]);
    const out = JSON.parse(execFileSync('python3', ['-I', '-c', PY, f]).toString());
    expect(out.names).toEqual(['index.html', 'assets/a.css', 'ünï.md', 'empty.txt']);
    expect(out.css).toBe(new TextDecoder().decode(css));
    fs.rmSync(dir, { recursive: true });
  });
});
