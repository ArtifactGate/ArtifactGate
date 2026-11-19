import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { downloadFile } from '@/content/downloads';

describe('downloadFile', () => {
  it('serves the CLI and the skill from the app folder', async () => {
    const cli = await downloadFile('ag.mjs');
    expect(cli?.contentType).toBe('text/javascript; charset=utf-8');
    expect(Buffer.from(cli!.bytes).equals(fs.readFileSync('cli/ag.mjs'))).toBe(true);
    const skill = await downloadFile('SKILL.md');
    expect(skill?.contentType).toBe('text/markdown; charset=utf-8');
    expect(Buffer.from(skill!.bytes).equals(fs.readFileSync('skills/artifactgate/SKILL.md'))).toBe(true);
  });

  it('serves nothing else', async () => {
    for (const name of ['../package.json', 'x', '.env', 'ag.mjs/../.env', 'skill.md']) expect(await downloadFile(name)).toBeNull();
  });
});
