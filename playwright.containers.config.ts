import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests of the real app with a real container engine (Docker by default). Opt-in:
 * `npm run test:e2e:containers`. The first run downloads about 1.5 GB of tools into a
 * `kozmo-test-e2e-tools` volume; `KOZMO_TEST_KEEP_TOOLS=1` keeps it between runs.
 * `KOZMO_TEST_REAL_OPENCODE=1` adds a real conversation with OpenCode's free model.
 */
export default defineConfig({
  testDir: 'tests/e2e-containers',
  timeout: 20 * 60_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  globalSetup: './tests/e2e-containers/global-setup.ts',
  globalTeardown: './tests/e2e-containers/global-teardown.ts',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
