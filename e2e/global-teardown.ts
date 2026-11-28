import fs from 'node:fs';
import path from 'node:path';

/** Fails the run when the server tried to write into its read-only app tree (logged by scripts/e2e-server.mts). */
export default function globalTeardown(): void {
  const log = path.resolve('e2e', '.write-errors.log'); // Playwright runs from the repo root
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '';
  if (lines) throw new Error(`the server wrote into its read-only app files (the image and Helm chart refuse that):\n${lines.slice(0, 2000)}`);
}
