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

  it.each([['mysql', 'docker-compose.mysql.yml'], ['mariadb', 'docker-compose.mariadb.yml'], ['mcr.microsoft.com/azure-storage/azurite', 'docker-compose.azurite.yml']])("CI's %s service uses the same pinned image as %s", (name, file) => {
    const re = new RegExp(`image:\\s*(${name.replaceAll('.', '\\.')}:\\S+)`);
    const ci = read('.github/workflows/ci.yml').match(re)?.[1];
    expect(ci).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(ci).toBe(read(file).match(re)?.[1]);
  });

  it('the Dockerfile installs the pnpm version package.json pins, not a copy of it', () => {
    expect(JSON.parse(read('package.json')).packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(read('Dockerfile')).not.toMatch(/pnpm@\d/);
  });

  it('the published image carries an SBOM and SLSA provenance, and CI checks they are attached', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toMatch(/sbom: true/);
    expect(ci).toMatch(/provenance: mode=max/);
    expect(ci).toMatch(/imagetools inspect .*\.SBOM/);
  });

  it('every third-party action is pinned by commit SHA', () => {
    for (const m of read('.github/workflows/ci.yml').matchAll(/uses:\s*(\S+)/g)) expect(m[1], m[1]).toMatch(/@[0-9a-f]{40}$/);
  });

  it('the dev compose Postgres is the same pinned image', () => {
    const pin = read('docker-compose.postgres.yml').match(/image:\s*(postgres:\S+)/)?.[1];
    expect(read('docker-compose.dev.yml').match(/image:\s*(postgres:\S+)/)?.[1]).toBe(pin);
  });

  it('every CI job has a timeout, and the image waits for every database job', () => {
    const ci = read('.github/workflows/ci.yml');
    const jobs = ci.slice(ci.indexOf('\njobs:')).split(/\n {2}(?=[a-z][\w-]*:\n)/).slice(1);
    expect(jobs.map((j) => j.split(':')[0])).toEqual(['test', 'test-mysql', 'image']);
    for (const j of jobs) expect(j, j.split(':')[0]).toMatch(/\n {4}timeout-minutes: \d+/);
    expect(ci).toMatch(/needs: \[test, test-mysql\]/);
  });
});
