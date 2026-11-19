import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..', '..');

/** Electron's own binary, from the `electron` package. */
export const electronPath = require('electron') as unknown as string;
export const fakeAgentPath = path.join(root, 'tests', 'fake-agent', 'agent.mjs');

export interface LaunchOptions {
  dataDir: string;
  env?: Record<string, string>;
  /**
   * Run a packaged build instead of `out/` (path to its executable). Defaults to
   * KOZMO_E2E_EXECUTABLE, so the whole suite can run against an installer's output.
   */
  executablePath?: string;
}

export interface RunningApp {
  app: ElectronApplication;
  page: Page;
}

export function newDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'kozmo-e2e-'));
}

export function removeDataDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Chromium flags for headless CI machines. */
function chromiumArgs(): string[] {
  const args: string[] = [];
  if (process.platform === 'linux') args.push('--disable-gpu');
  // Root (as in the Arch Linux CI container) cannot use Chromium's sandbox.
  if (process.env['KOZMO_E2E_NO_SANDBOX'] === '1' || process.getuid?.() === 0)
    args.push('--no-sandbox');
  return args;
}

export async function launch(options: LaunchOptions): Promise<RunningApp> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  Object.assign(env, {
    KOZMO_USER_DATA_DIR: options.dataDir,
    KOZMO_FAKE_AGENT_PATH: fakeAgentPath,
    KOZMO_ENABLE_FAKE_AGENT: '1',
    ...options.env,
  });
  const packaged = options.executablePath ?? process.env['KOZMO_E2E_EXECUTABLE'];
  const app = await electron.launch(
    packaged
      ? { executablePath: packaged, args: chromiumArgs(), env }
      : { executablePath: electronPath, args: [root, ...chromiumArgs()], env, cwd: root },
  );
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByTestId('bot-list')).toBeVisible();
  return { app, page };
}

export async function createBot(
  page: Page,
  name: string,
  autonomy: 'ask' | 'auto-edit' | 'full' = 'ask',
): Promise<void> {
  await page.getByTestId('new-bot').click();
  await page.getByTestId('bot-name-input').fill(name);
  await page.getByTestId('provider-select').selectOption('fake');
  await page.getByTestId('autonomy-select').selectOption(autonomy);
  await page.getByTestId('create-bot').click();
  await expect(page.getByTestId('bot-title')).toHaveText(name);
  await expect(page.getByTestId('composer-input')).toBeVisible();
}

export async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('composer-input').fill(text);
  await page.getByTestId('send').click();
}

export async function waitForTurnState(page: Page, state: string): Promise<void> {
  await expect(page.getByTestId('turn-state')).toHaveAttribute('data-state', state);
}

export function lastBotMessage(page: Page) {
  return page.getByTestId('bot-message').last();
}
