import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Database } from '../../src/main/storage/database';
import { Store } from '../../src/main/storage/store';
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Locator,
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
   * `none` (the default) points the app at a socket where nothing answers, so the suite behaves
   * the same with or without a container engine on the machine; `host` lets it find the
   * machine's engine, as a person's app would.
   */
  engine?: 'none' | 'host';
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

/** Saves an engine address where nothing answers, as a person could in Settings. */
export function pointAtDeadEngine(dataDir: string): void {
  const db = Database.open(path.join(dataDir, 'kozmo.db'));
  try {
    const store = new Store(db);
    store.saveSettings({
      ...store.getSettings(),
      engineEndpoint:
        process.platform === 'win32'
          ? 'npipe:////./pipe/kozmo-test-no-engine'
          : `unix://${path.join(dataDir, 'no-engine.sock')}`,
    });
  } finally {
    db.close();
  }
}

export async function launch(options: LaunchOptions): Promise<RunningApp> {
  if ((options.engine ?? 'none') === 'none') pointAtDeadEngine(options.dataDir);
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
  // Someone without bots first sees the setup steps; the tests skip them.
  if ((await page.locator('[data-frame]').getAttribute('data-first-run')) === 'true') {
    await page.getByRole('button', { name: 'Skip setup' }).click();
    await expect(page.getByTestId('first-run')).toHaveCount(0);
  }
  return { app, page };
}

const autonomyLabels = {
  ask: 'Asks first',
  'auto-edit': 'Edits on its own',
  full: 'Works on its own',
} as const;

/** The conversation on screen (other recent ones stay mounted, hidden). */
export function activeView(page: Page) {
  return page.locator('[data-conversation][data-active="true"]');
}

/** Chooses an option of a choice list by clicking its row, as a person does. */
export async function choose(scope: Locator, title: string): Promise<void> {
  const radio = scope.getByRole('radio', { name: new RegExp(`^${title}`) });
  if (await radio.isChecked()) return;
  await scope.locator('label', { has: radio }).click();
  await expect(radio).toBeChecked();
}

export async function createBot(
  page: Page,
  name: string,
  autonomy: 'ask' | 'auto-edit' | 'full' = 'ask',
  options: { kind?: 'local' | 'container'; agent?: RegExp } = {},
): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Team' })
    .getByRole('button', { name: 'New bot' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'New bot' });
  await dialog.getByLabel('Name').fill(name);
  await choose(dialog, options.kind === 'container' ? 'Its own computer' : 'This machine');
  await dialog.getByRole('combobox', { name: 'Agent' }).click();
  await page.getByRole('option', { name: options.agent ?? /Fake agent/ }).click();
  await choose(dialog, autonomyLabels[autonomy]);
  await dialog.getByRole('button', { name: 'Create bot' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('bot-title')).toHaveText(name);
  await expect(activeView(page).getByRole('textbox', { name: `Message ${name}` })).toBeVisible();
}

export async function send(page: Page, text: string): Promise<void> {
  const view = activeView(page);
  await view.getByTestId('composer-input').fill(text);
  await view.getByTestId('send').click();
}

export async function waitForTurnState(page: Page, state: string): Promise<void> {
  await expect(activeView(page).getByTestId('turn-state')).toHaveAttribute('data-state', state);
}

export function lastBotMessage(page: Page) {
  return activeView(page).getByTestId('bot-message').last();
}

export function lastNotice(page: Page) {
  return activeView(page).getByTestId('notice').last();
}
