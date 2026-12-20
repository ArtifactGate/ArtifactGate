import { defineConfig } from 'vitest/config';
import path from 'node:path';

// Every test file starts with a fresh migrated MySQL database (~3 s of DDL); on CI's shared host that spikes
// past the 5 s / 10 s defaults while the other suites run, failing a random test. Other dialects keep the defaults.
const slowDdl = process.env.TEST_DB_DIALECT === 'mysql';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: {
    include: ['tests/**/*.test.ts'], environment: 'node', fileParallelism: false,
    ...(slowDdl && { testTimeout: 30_000, hookTimeout: 30_000 }),
  },
});
