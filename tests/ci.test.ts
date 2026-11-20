import { describe, expect, it } from 'vitest';
import fs from 'node:fs';

const read = (f: string) => fs.readFileSync(f, 'utf8');

describe('CI and image pins', () => {
  it("CI's Postgres service uses the same pinned image as docker-compose.postgres.yml (the one Dependabot bumps)", () => {
    const ci = read('.github/workflows/ci.yml').match(/image:\s*(postgres:\S+)/)?.[1];
    const compose = read('docker-compose.postgres.yml').match(/image:\s*(postgres:\S+)/)?.[1];
    expect(ci).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(ci).toBe(compose);
  });

  it('the Dockerfile installs the pnpm version package.json pins, not a copy of it', () => {
    expect(JSON.parse(read('package.json')).packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(read('Dockerfile')).not.toMatch(/pnpm@\d/);
  });
});
