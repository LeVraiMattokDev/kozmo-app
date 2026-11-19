import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
  /** Leave the first-run steps on screen instead of skipping them. */
  keepFirstRun?: boolean;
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

/** Saves an engine address in the profile's settings, as a person could in Settings. */
export function pointAtEngine(dataDir: string, endpoint: string): void {
  const db = Database.open(path.join(dataDir, 'kozmo.db'));
  try {
    const store = new Store(db);
    store.saveSettings({ ...store.getSettings(), engineEndpoint: endpoint });
  } finally {
    db.close();
  }
}

/** Saves an engine address where nothing answers. */
export function pointAtDeadEngine(dataDir: string): void {
  pointAtEngine(
    dataDir,
    process.platform === 'win32'
      ? 'npipe:////./pipe/kozmo-test-no-engine'
      : `unix://${path.join(dataDir, 'no-engine.sock')}`,
  );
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
  if (
    !options.keepFirstRun &&
    (await page.locator('[data-frame]').getAttribute('data-first-run')) === 'true'
  ) {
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
  const name = new RegExp(`^${title}`);
  const radio = scope.getByRole('radio', { name });
  if (await radio.isChecked()) return;
  // `has` is matched inside each label, so it takes a locator relative to the label.
  await scope.locator('label', { has: scope.page().getByRole('radio', { name }) }).click();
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

/**
 * Saves a screenshot of the real app when KOZMO_SHOTS_DIR is set (for looking at each flow), and
 * does nothing otherwise.
 */
export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['KOZMO_SHOTS_DIR'];
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  // Let fonts, transitions (at most 200 ms) and the next frame settle.
  await page.waitForTimeout(260);
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

/**
 * Answers the core's system dialogs, which a test cannot click: the next folder or file pickers
 * return `open`, the next save dialog returns `save`.
 */
export async function answerDialogs(
  app: ElectronApplication,
  answers: { open?: string[]; save?: string | null },
): Promise<void> {
  await app.evaluate(({ dialog }, a) => {
    const target = dialog as unknown as Record<string, unknown>;
    if (a.open)
      target['showOpenDialog'] = () => Promise.resolve({ canceled: false, filePaths: a.open });
    if (a.save !== undefined)
      target['showSaveDialog'] = () =>
        Promise.resolve(
          a.save === null ? { canceled: true } : { canceled: false, filePath: a.save },
        );
  }, answers);
}

/**
 * Gives the app a keychain on machines without one (Linux CI has no keyring), by standing in for
 * Electron's safeStorage in the test's main process only. Secrets stay in the test's profile.
 */
export async function fakeKeychain(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ safeStorage }) => {
    const target = safeStorage as unknown as Record<string, unknown>;
    target['isAsyncEncryptionAvailable'] = () => Promise.resolve(true);
    target['getSelectedStorageBackend'] = () => 'gnome_libsecret';
    target['encryptStringAsync'] = (text: string) => Promise.resolve(Buffer.from(`kz:${text}`));
    target['decryptStringAsync'] = (data: Buffer) =>
      Promise.resolve({ result: data.toString().slice(3), shouldReEncrypt: false });
  });
}

/** The text a terminal shows (xterm's rows). */
export function terminalText(scope: Locator): Promise<string> {
  return scope.locator('.xterm-rows').innerText();
}

/** Opens the computer panel on a tab. */
export async function openComputer(
  page: Page,
  tab: 'Activity' | 'Terminal' | 'Files' | 'Shared',
): Promise<Locator> {
  // Whether the panel is open is the toggle's state. Never infer it from what is visible at
  // one instant: while a dialog or menu is open or closing, the rest of the app is hidden from
  // assistive technology (so from role locators) without the panel going anywhere, and clicking
  // the toggle then would close the panel.
  const toggle = page.getByTestId('toggle-computer');
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const panel = page.getByRole('tablist', { name: 'Computer views' });
  try {
    await panel.getByRole('tab', { name: tab }).click({ timeout: 10_000 });
  } catch (error) {
    await shot(page, `failed-open-${tab.toLowerCase()}`);
    throw error;
  }
  return page.locator('[role="tabpanel"][data-state="active"]');
}

/** The installation id of a profile (the owner label of its engine objects). */
export function installationIdOf(dataDir: string): string {
  const db = Database.open(path.join(dataDir, 'kozmo.db'));
  try {
    return new Store(db).installationId(() => {
      throw new Error('This profile has no installation id yet');
    });
  } finally {
    db.close();
  }
}
