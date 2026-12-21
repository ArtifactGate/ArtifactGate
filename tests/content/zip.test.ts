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
  it.skipIf(!tools)('writes an archive unzip accepts, keeping folders and UTF-8 names', async () => {
    const css = enc('a{color:red}\n'.repeat(50));
    const bytes = await zip([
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

  it('stores already-compressed files as-is (method 0) and deflates text (method 8)', async () => {
    const png = new Uint8Array(4096); // compressible bytes, but a .png is never deflated again
    const bytes = Buffer.from(await zip([{ path: 'a.png', bytes: png }, { path: 'b.css', bytes: enc('a{}'.repeat(500)) }]));
    const methods: number[] = [];
    for (let i = 0; i + 4 <= bytes.length; i++) if (bytes.readUInt32LE(i) === 0x04034b50) methods.push(bytes.readUInt16LE(i + 8));
    expect(methods).toEqual([0, 8]);
  });
});

describe('contentDisposition', () => {
  it('ASCII fallback without quotes/control chars, exact name in filename*', async () => {
    const { contentDisposition } = await import('@/content/disposition');
    expect(contentDisposition('plan-v2.zip')).toBe(`attachment; filename="plan-v2.zip"; filename*=UTF-8''plan-v2.zip`);
    const h = contentDisposition('ünï "x"\r\n.md');
    expect(h).not.toMatch(/[\r\n]/);
    expect(h).toContain(`filename="_n_ _x___.md"`);
    expect(h).toContain(`filename*=UTF-8''%C3%BCn%C3%AF%20%22x%22%0D%0A.md`);
  });
});
