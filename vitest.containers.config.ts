import { defineConfig } from 'vitest/config';

/**
 * Integration tests against a real container engine: `npm run test:containers`, with
 * KOZMO_TEST_ENGINE=docker (default) or podman. Every engine object they create is named
 * `kozmo-test-…` and removed at the end, even after failures.
 */
export default defineConfig({
  test: {
    include: ['tests/containers/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['tests/containers/global-setup.ts'],
    // Preparing the tools volume downloads about 1.5 GB the first time.
    testTimeout: 20 * 60_000,
    hookTimeout: 20 * 60_000,
    pool: 'forks',
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
