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
    execFileSync('helm', ['lint', '--strict', CHART, ...base], { stdio: 'pipe' });
    const out = render(...base);
    const dep = doc(out, 'Deployment');
    expect(dep).toMatch(/replicas: 1\b/);
    expect(dep).toMatch(/type: Recreate/);
    expect(dep).toMatch(/runAsNonRoot: true/);
    expect(dep).toMatch(/readOnlyRootFilesystem: true/);
    expect(dep).toMatch(/name: tmp\s+mountPath: \/tmp/); // the one writable path besides /data
    expect(dep).toMatch(/path: \/readyz/);
    expect(dep).toMatch(/name: DATABASE_URL\s+value: file:\/data\/artifactgate.db/);
    expect(dep).toMatch(/name: STORAGE_PATH\s+value: \/data\/blobs/);
    expect(dep).toMatch(/claimName: ag-data/);
    expect(doc(out, 'PersistentVolumeClaim')).toMatch(/helm.sh\/resource-policy: keep/);
    const ing = doc(out, 'Ingress');
    expect(ing).toContain('host: "ag.example.com"');
    expect(ing).toContain('host: "*.usercontent.example.net"');
    expect(doc(out, 'Secret')).toContain('APP_SECRET:');
    expect(dep).toMatch(/imagePullPolicy: Always/); // "latest" would otherwise never be pulled again
    expect(dep).toMatch(/automountServiceAccountToken: false/);
    expect(dep).toMatch(/fsGroupChangePolicy: OnRootMismatch/);
  });

  it.runIf(hasHelm || process.env.CI)('renders every optional block (pull secrets, annotations, scheduling, env, TLS off, existing claim) and lints strict', () => {
    const all = [...base, '--set', 'image.tag=sha-abc1234', '--set', 'imagePullSecrets[0].name=ghcr-pull', '--set', 'podAnnotations.team=platform',
      '--set', 'nodeSelector.disk=ssd', '--set', 'tolerations[0].key=dedicated', '--set', 'tolerations[0].operator=Exists',
      '--set', 'affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].key=kubernetes.io/arch',
      '--set', 'affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].operator=Exists',
      '--set', 'env.OIDC_ISSUER=https://accounts.google.com', '--set', 'env.MAX_UPLOAD_BYTES=1000', '--set', 'ingress.className=traefik',
      '--set', 'ingress.annotations.a=b', '--set', 'ingress.tls.enabled=false', '--set', 'persistence.existingClaim=my-pvc', '--set', 'appUrl=https://ag.example.com:8443'];
    execFileSync('helm', ['lint', '--strict', CHART, ...all], { stdio: 'pipe' });
    const out = render(...all);
    const dep = doc(out, 'Deployment');
    expect(dep).toMatch(/imagePullSecrets:\n\s+- name: ghcr-pull/);
    expect(dep).toMatch(/team: platform/);
    expect(dep).toMatch(/nodeSelector:\n\s+disk: ssd/);
    expect(dep).toMatch(/tolerations:\n\s+- key: dedicated/);
    expect(dep).toMatch(/name: MAX_UPLOAD_BYTES\s+value: "1000"/);
    expect(dep).toMatch(/claimName: my-pvc/);
    expect(dep).toMatch(/image: "ghcr.io\/artifactgate\/artifactgate:sha-abc1234"\s+imagePullPolicy: IfNotPresent/);
    expect(doc(out, 'PersistentVolumeClaim')).toBe('');
    const ing = doc(out, 'Ingress');
    expect(ing).toMatch(/ingressClassName: traefik/);
    expect(ing).not.toMatch(/tls:/);
    expect(ing).toContain('host: "ag.example.com"'); // port dropped: not valid in an Ingress host
  });

  it.runIf(hasHelm || process.env.CI)('postgres + s3 needs no volume; an existing secret replaces the generated one', () => {
    const out = render('--set', 'appUrl=https://ag.example.com', '--set', 'contentDomain=usercontent.example.net', '--set', 'database.dialect=postgres', '--set', 'storage.driver=s3', '--set', 'storage.s3.endpoint=http://minio:9000',
      '--set', 'storage.s3.bucket=ag-files', '--set', 'storage.s3.accessKeyId=k', '--set', 'persistence.enabled=false', '--set', 'secret.existingSecret=my-env');
    expect(doc(out, 'PersistentVolumeClaim')).toBe('');
    expect(doc(out, 'Secret')).toBe('');
    const dep = doc(out, 'Deployment');
    expect(dep).not.toMatch(/mountPath: \/data/);
    expect(dep).toMatch(/name: S3_BUCKET\s+value: "ag-files"/);
    expect(dep).toMatch(/secretRef:\s+name: my-env/);
  });

  it.runIf(hasHelm || process.env.CI)('mysql + azure needs no volume and passes the AZURE_STORAGE_* settings', () => {
    const out = render('--set', 'appUrl=https://ag.example.com', '--set', 'contentDomain=usercontent.example.net', '--set', 'database.dialect=mysql', '--set', 'storage.driver=azure',
      '--set', 'storage.azure.account=agfiles', '--set', 'storage.azure.container=artifacts', '--set', 'persistence.enabled=false', '--set', 'secret.existingSecret=my-env');
    expect(doc(out, 'PersistentVolumeClaim')).toBe('');
    const dep = doc(out, 'Deployment');
    expect(dep).toMatch(/name: DB_DIALECT\s+value: "mysql"/);
    expect(dep).toMatch(/name: AZURE_STORAGE_ACCOUNT\s+value: "agfiles"/);
    expect(dep).toMatch(/name: AZURE_STORAGE_CONTAINER\s+value: "artifacts"/);
    expect(dep).not.toMatch(/AZURE_STORAGE_ENDPOINT|S3_/); // default endpoint; no S3 settings
    expect(dep).toMatch(/replicas: 1\s/);
    expect(dep).toMatch(/type: Recreate/);
    expect(dep).not.toMatch(/RATE_LIMIT_STORE/);
  });

  it.runIf(hasHelm || process.env.CI)('replicaCount > 1: rolling updates and shared rate limits; refused with SQLite or local files', () => {
    const shared = ['--set', 'appUrl=https://ag.example.com', '--set', 'contentDomain=usercontent.example.net', '--set', 'database.dialect=postgres', '--set', 'storage.driver=s3',
      '--set', 'storage.s3.endpoint=http://minio:9000', '--set', 'storage.s3.bucket=ag-files', '--set', 'storage.s3.accessKeyId=k', '--set', 'persistence.enabled=false', '--set', 'secret.existingSecret=my-env'];
    const dep = doc(render(...shared, '--set', 'replicaCount=3'), 'Deployment');
    expect(dep).toMatch(/replicas: 3\s/);
    expect(dep).toMatch(/type: RollingUpdate/);
    expect(dep).toMatch(/name: RATE_LIMIT_STORE\s+value: database/);
    expect(fails(...base, '--set', 'replicaCount=2')).toMatch(/replicaCount > 1 needs database.dialect postgres or mysql/);
    expect(fails(...shared, '--set', 'replicaCount=0')).toMatch(/replicaCount|minimum/);
  });

  it.runIf(hasHelm || process.env.CI)('refuses incomplete settings with a clear message', () => {
    expect(fails('--set', 'contentDomain=usercontent.example.net', '--set', `secret.values.APP_SECRET=${'x'.repeat(40)}`)).toMatch(/appUrl is required/);
    expect(fails('--set', 'appUrl=https://ag.example.com', '--set', 'contentDomain=c.example.net')).toMatch(/APP_SECRET/);
    expect(fails(...base, '--set', 'storage.driver=s3')).toMatch(/S3_SECRET_ACCESS_KEY|storage.s3.endpoint/);
    expect(fails(...base, '--set', 'storage.driver=s3', '--set', 'secret.values.S3_SECRET_ACCESS_KEY=s')).toMatch(/storage.s3.endpoint/);
    expect(fails(...base, '--set', 'database.dialect=postgres')).toMatch(/DATABASE_URL/);
    expect(fails(...base, '--set', 'database.dialect=mysql')).toMatch(/mysql:\/\/user:pass@host:3306/);
    expect(fails(...base, '--set', 'database.dialect=oracle')).toMatch(/dialect/);
    expect(fails('--set', 'appUrl=https://ag.example.com', '--set', 'contentDomain=c.example.net', '--set', 'secret.values.APP_SECRET=short')).toMatch(/32\+ random bytes/);
    expect(fails(...base, '--set', 'persistence.enabled=false')).toMatch(/enable persistence/);
    expect(fails(...base, '--set', 'storage.driver=azure')).toMatch(/AZURE_STORAGE_KEY|storage.azure.account/);
    expect(fails(...base, '--set', 'storage.driver=azure', '--set', 'secret.values.AZURE_STORAGE_KEY=k')).toMatch(/storage.azure.account and container/);
    expect(fails(...base, '--set', 'storage.driver=gcs')).toMatch(/driver/);
  });
});
