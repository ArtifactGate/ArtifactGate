import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The Helm chart (deploy/helm/artifactgate) rendered with `helm template`. Needs the helm binary: GitHub's runners
 * have it, so in CI a missing helm is a failure; locally the test is skipped without it.
 */
const CHART = path.join(import.meta.dirname, '..', 'deploy', 'helm', 'artifactgate');
const hasHelm = spawnSync('helm', ['version', '--short']).status === 0;
const base = ['--set', 'appUrl=https://ag.example.com', '--set', 'contentDomain=usercontent.example.net', '--set', 'secret.values.APP_SECRET=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'];
const render = (...args: string[]) => execFileSync('helm', ['template', 'ag', CHART, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const fails = (...args: string[]) => {
  const r = spawnSync('helm', ['template', 'ag', CHART, ...args], { encoding: 'utf8' });
  expect(r.status).not.toBe(0);
  return r.stderr;
};
const doc = (out: string, kind: string) => out.split(/^---$/m).find((d) => new RegExp(`^kind: ${kind}$`, 'm').test(d)) ?? '';

describe('helm chart', () => {
  it('is complete on disk (always checked)', () => {
    for (const f of ['Chart.yaml', 'values.yaml', 'values.schema.json', 'templates/deployment.yaml', 'templates/ingress.yaml', 'templates/service.yaml', 'templates/pvc.yaml', 'templates/secret.yaml', 'templates/NOTES.txt']) {
      expect(fs.existsSync(path.join(CHART, f)), f).toBe(true);
    }
    JSON.parse(fs.readFileSync(path.join(CHART, 'values.schema.json'), 'utf8'));
  });

  it.runIf(hasHelm || process.env.CI)('lints, and renders one Recreate replica with probes, the data volume and both ingress hosts', () => {
    expect(hasHelm, 'helm must be installed in CI').toBe(true);
    execFileSync('helm', ['lint', CHART, ...base], { stdio: 'pipe' });
    const out = render(...base);
    const dep = doc(out, 'Deployment');
    expect(dep).toMatch(/replicas: 1\b/);
    expect(dep).toMatch(/type: Recreate/);
    expect(dep).toMatch(/runAsNonRoot: true/);
    expect(dep).toMatch(/path: \/readyz/);
    expect(dep).toMatch(/name: DATABASE_URL\s+value: file:\/data\/artifactgate.db/);
    expect(dep).toMatch(/name: STORAGE_PATH\s+value: \/data\/blobs/);
    expect(dep).toMatch(/claimName: ag-data/);
    expect(doc(out, 'PersistentVolumeClaim')).toMatch(/helm.sh\/resource-policy: keep/);
    const ing = doc(out, 'Ingress');
    expect(ing).toContain('host: "ag.example.com"');
    expect(ing).toContain('host: "*.usercontent.example.net"');
    expect(doc(out, 'Secret')).toContain('APP_SECRET:');
  });

  it.runIf(hasHelm || process.env.CI)('postgres + s3 needs no volume; an existing secret replaces the generated one', () => {
    const out = render(...base, '--set', 'database.dialect=postgres', '--set', 'storage.driver=s3', '--set', 'storage.s3.endpoint=http://minio:9000',
      '--set', 'storage.s3.bucket=ag-files', '--set', 'storage.s3.accessKeyId=k', '--set', 'persistence.enabled=false', '--set', 'secret.existingSecret=my-env');
    expect(doc(out, 'PersistentVolumeClaim')).toBe('');
    expect(doc(out, 'Secret')).toBe('');
    const dep = doc(out, 'Deployment');
    expect(dep).not.toMatch(/mountPath: \/data/);
    expect(dep).toMatch(/name: S3_BUCKET\s+value: "ag-files"/);
    expect(dep).toMatch(/secretRef:\s+name: my-env/);
  });

  it.runIf(hasHelm || process.env.CI)('refuses incomplete settings with a clear message', () => {
    expect(fails('--set', 'contentDomain=usercontent.example.net', '--set', 'secret.values.APP_SECRET=x')).toMatch(/appUrl is required/);
    expect(fails('--set', 'appUrl=https://ag.example.com', '--set', 'contentDomain=c.example.net')).toMatch(/APP_SECRET/);
    expect(fails(...base, '--set', 'storage.driver=s3')).toMatch(/storage.s3.endpoint/);
    expect(fails(...base, '--set', 'persistence.enabled=false')).toMatch(/enable persistence/);
    expect(fails(...base, '--set', 'database.dialect=mysql')).toMatch(/dialect/);
  });
});
