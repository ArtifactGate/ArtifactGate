import { describe, expect, it } from 'vitest';
import fs from 'node:fs';

const read = (f: string) => fs.readFileSync(f, 'utf8');
// CI runs on Woodpecker (.woodpecker/): test.yaml (SQLite, Postgres, build, e2e), mysql.yaml (MySQL + MariaDB matrix),
// image.yaml (publish after both).
const testCi = () => read('.woodpecker/test.yaml');
const mysqlCi = () => read('.woodpecker/mysql.yaml');
const imageCi = () => read('.woodpecker/image.yaml');

describe('CI and image pins', () => {
  it("CI's Postgres service uses the same pinned image as deploy/compose/docker-compose.postgres.yml (the one Dependabot bumps)", () => {
    const ci = testCi().match(/image:\s*(postgres:\S+)/)?.[1];
    const compose = read('deploy/compose/docker-compose.postgres.yml').match(/image:\s*(postgres:\S+)/)?.[1];
    expect(ci).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(ci).toBe(compose);
  });

  it.each([['mysql', 'deploy/compose/docker-compose.mysql.yml', mysqlCi], ['mariadb', 'deploy/compose/docker-compose.mariadb.yml', mysqlCi], ['mcr.microsoft.com/azure-storage/azurite', 'deploy/compose/docker-compose.azurite.yml', testCi]])("CI's %s service uses the same pinned image as %s", (name, file, ci) => {
    const pin = new RegExp(`(?:image:|-)\\s*(${name.replaceAll('.', '\\.')}:\\S+)`);
    const got = ci().match(pin)?.[1];
    expect(got).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(got).toBe(read(file).match(new RegExp(`image:\\s*(${name.replaceAll('.', '\\.')}:\\S+)`))?.[1]);
  });

  it('the Dockerfile installs the pnpm version package.json pins, not a copy of it', () => {
    expect(JSON.parse(read('package.json')).packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(read('Dockerfile')).not.toMatch(/pnpm@\d/);
  });

  it('the published image carries an SBOM and SLSA provenance, and CI checks they are attached', () => {
    const ci = imageCi();
    expect(ci).toMatch(/--sbom=true/);
    expect(ci).toMatch(/--provenance=mode=max/);
    expect(ci).toMatch(/imagetools inspect .*\.SBOM/);
  });

  it('the dev compose Postgres is the same pinned image', () => {
    const pin = read('deploy/compose/docker-compose.postgres.yml').match(/image:\s*(postgres:\S+)/)?.[1];
    expect(read('deploy/compose/docker-compose.dev.yml').match(/image:\s*(postgres:\S+)/)?.[1]).toBe(pin);
  });

  it('the image is published only from main, after every database job', () => {
    const ci = imageCi();
    expect(ci).toMatch(/\ndepends_on: \[test, mysql\]/);
    expect(ci).toMatch(/branch: main/);
    expect(ci).not.toMatch(/pull_request/);
  });
});
