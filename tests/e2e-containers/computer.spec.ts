/**
 * A bot with an isolated computer on the real engine, driven through the real app.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  activeView,
  answerDialogs,
  createBot,
  installationIdOf,
  lastBotMessage,
  lastNotice,
  launch,
  newDataDir,
  openComputer,
  removeDataDir,
  send,
  shot,
  terminalText,
  waitForTurnState,
} from '../e2e/app';
import { E2E_PREFIX, objectsOf } from './engine';

const env = { KOZMO_ENGINE_PREFIX: E2E_PREFIX };

async function computerState(page: Page): Promise<string | null> {
  return page.getByTestId('computer-state').getAttribute('data-state');
}

test('first run finds Docker; an isolated computer is prepared with progress and runs every scenario', async () => {
  const dataDir = newDataDir();
  const shared = mkdtempSync(path.join(tmpdir(), 'kozmo-e2e-shared-'));
  try {
    let { app, page } = await launch({ dataDir, engine: 'host', env, keepFirstRun: true });
    const card = page.getByTestId('first-run').getByTestId('engine-card');
    await expect(card).toHaveAttribute('data-state', 'found');
    await expect(card).toContainText('Docker Engine');
    await shot(page, 'c01-first-run-docker');
    await page.getByRole('button', { name: 'Skip setup' }).click();

    await createBot(page, 'Iso', 'ask', { kind: 'container' });
    await openComputer(page, 'Activity');
    await send(page, 'hello from an isolated computer');
    // Preparation shows the core's progress; the first one installs the tools.
    const progress = page.getByTestId('computer-progress');
    await expect(progress).toBeVisible({ timeout: 60_000 });
    await shot(page, 'c02-preparing');
    let sawTools = false;
    for (let i = 0; i < 600 && (await progress.isVisible()); i++) {
      const label = (await page.getByTestId('progress-label').textContent()) ?? '';
      if (!sawTools && /tools/i.test(label)) {
        sawTools = true;
        await shot(page, 'c03-preparing-tools');
      }
      await page.waitForTimeout(1000);
    }
    await expect(lastBotMessage(page)).toHaveText('You said: hello from an isolated computer', {
      timeout: 15 * 60_000,
    });
    await waitForTurnState(page, 'completed');
    await expect.poll(() => computerState(page), { timeout: 180_000 }).toBe('running');
    await shot(page, 'c04-first-reply');

    // Every scenario inside the container.
    const view = activeView(page);
    await send(page, 'think');
    await waitForTurnState(page, 'completed');
    await send(page, 'plan');
    await waitForTurnState(page, 'completed');
    await send(page, 'tools');
    await waitForTurnState(page, 'completed');
    await view.getByTestId('tool-group').last().getByRole('button').first().click();
    const edit = view.locator('[data-testid="tool-call"][data-kind="edit"]').last();
    await edit.getByRole('button').first().click();
    await expect(edit).toContainText('/root/src/app.ts');
    await shot(page, 'c05-container-tools');
    await send(page, 'permission');
    const approval = view.getByTestId('approval').last();
    await expect(approval).toHaveAttribute('data-state', 'pending');
    await page.keyboard.press('y');
    await expect(approval).toHaveAttribute('data-state', 'answered');
    await waitForTurnState(page, 'completed');
    await send(page, 'files name=notes.txt');
    await waitForTurnState(page, 'completed');
    await send(page, 'error');
    await waitForTurnState(page, 'failed');
    await send(page, 'crash');
    await waitForTurnState(page, 'failed');
    await expect(lastNotice(page)).toBeVisible();
    await send(page, 'hello after the crash');
    await expect(lastBotMessage(page)).toHaveText('You said: hello after the crash');
    await send(page, 'hang');
    await expect(lastBotMessage(page)).toBeVisible();
    await view.getByRole('button', { name: 'Stop Iso' }).click();
    await waitForTurnState(page, 'cancelled');
    await shot(page, 'c06-container-scenarios');

    // Stats and Activity.
    const activity = await openComputer(page, 'Activity');
    await expect(page.getByRole('definition').first()).toBeVisible();
    await expect(activity.getByRole('list', { name: 'Activity' })).toBeVisible();
    await shot(page, 'c07-stats-activity');

    // Terminal: type, see the echo, resize the panel.
    const terminal = await openComputer(page, 'Terminal');
    const screen = terminal.getByTestId('terminal');
    await expect(screen).toBeVisible();
    await screen.click();
    await page.keyboard.type('echo kozmo-$((40+2)) && pwd');
    await page.keyboard.press('Enter');
    await expect.poll(() => terminalText(terminal), { timeout: 20_000 }).toContain('kozmo-42');
    await expect.poll(() => terminalText(terminal)).toContain('/root');
    const resizer = page.getByRole('separator').last();
    const box = await resizer.boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x - 160, box.y + box.height / 2, { steps: 8 });
      await page.mouse.up();
    }
    await page.keyboard.type('tput cols');
    await page.keyboard.press('Enter');
    await shot(page, 'c08-terminal');

    // Files: browse, preview, new folder, rename, upload, download, delete.
    const files = await openComputer(page, 'Files');
    const tree = files.getByRole('tree', { name: 'Files' });
    await expect(tree.getByRole('treeitem', { name: /notes\.txt/ })).toBeVisible();
    await tree.getByRole('treeitem', { name: /notes\.txt/ }).click();
    await expect(files.getByRole('button', { name: 'Back to files' })).toBeVisible();
    await shot(page, 'c09-file-preview');
    await files.getByRole('button', { name: 'Back to files' }).click();
    await files.getByRole('button', { name: 'New folder' }).click();
    const folderDialog = page.getByRole('dialog', { name: 'New folder' });
    await folderDialog.getByRole('textbox', { name: 'Name' }).fill('work');
    await folderDialog.getByRole('button', { name: 'Create folder' }).click();
    await expect(tree.getByRole('treeitem', { name: /work/ })).toBeVisible();
    const upload = path.join(shared, 'from-host.txt');
    writeFileSync(upload, 'uploaded from this machine\n');
    await answerDialogs(app, { open: [upload] });
    await files.getByRole('button', { name: 'Upload files here' }).click();
    const uploaded = tree.getByRole('treeitem', { name: /from-host\.txt/ });
    await expect(uploaded).toBeVisible();
    await uploaded.hover();
    await uploaded.getByRole('button', { name: 'Actions for from-host.txt' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename from-host.txt' });
    await rename.getByRole('textbox', { name: 'Name' }).fill('kept.txt');
    await rename.getByRole('button', { name: 'Rename' }).click();
    const kept = tree.getByRole('treeitem', { name: /kept\.txt/ });
    await expect(kept).toBeVisible();
    const saved = path.join(shared, 'downloaded.txt');
    await answerDialogs(app, { save: saved });
    await kept.hover();
    await kept.getByRole('button', { name: 'Actions for kept.txt' }).click();
    await page.getByRole('menuitem', { name: 'Download' }).click();
    await expect.poll(() => existsSync(saved)).toBe(true);
    expect(readFileSync(saved, 'utf8')).toBe('uploaded from this machine\n');
    await kept.hover();
    await kept.getByRole('button', { name: 'Actions for kept.txt' }).click();
    await page.getByRole('menuitem', { name: 'Delete…' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(tree.getByRole('treeitem', { name: /kept\.txt/ })).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await shot(page, 'c10-files');

    // Share a folder read-write, then switch it to read-only.
    writeFileSync(path.join(shared, 'readme.txt'), 'shared\n');
    const sharedTab = await openComputer(page, 'Shared');
    await answerDialogs(app, { open: [shared] });
    await sharedTab.getByRole('button', { name: 'Share a folder' }).click();
    await sharedTab.getByRole('textbox', { name: /Name inside the computer/ }).fill('project');
    await sharedTab.getByRole('switch', { name: 'Read only' }).click();
    await sharedTab.getByRole('button', { name: 'Choose folder…' }).click();
    const folders = sharedTab.getByRole('list', { name: 'Shared folders' });
    await expect(folders.getByText('/shared/project', { exact: true })).toBeVisible();
    await expect(folders.getByText('Can change files')).toBeVisible();
    await sharedTab.getByRole('button', { name: 'Restart' }).click();
    // The callout goes once the computer has stopped and started again with the change.
    await expect(sharedTab.getByRole('button', { name: 'Restart' })).toHaveCount(0, {
      timeout: 180_000,
    });
    await expect.poll(() => computerState(page), { timeout: 180_000 }).toBe('running');
    await send(page, 'files name=../shared/project/from-bot.txt');
    await waitForTurnState(page, 'completed');
    // Written through the share, and handed back to this user on this machine.
    const written = path.join(shared, 'from-bot.txt');
    expect(readFileSync(written, 'utf8')).toBe('line one\nline two\nline three\n');
    expect(statSync(written).uid).toBe(process.getuid?.() ?? statSync(written).uid);
    await shot(page, 'c11-shared-rw');
    await sharedTab.getByRole('switch', { name: /Read only for \/shared\/project/ }).click();
    await expect(folders.getByText('Read only', { exact: true }).first()).toBeVisible();
    await sharedTab.getByRole('button', { name: 'Restart' }).click();
    // The callout goes once the computer has stopped and started again with the change.
    await expect(sharedTab.getByRole('button', { name: 'Restart' })).toHaveCount(0, {
      timeout: 180_000,
    });
    await expect.poll(() => computerState(page), { timeout: 180_000 }).toBe('running');
    await send(page, 'files name=../shared/project/refused.txt');
    await waitForTurnState(page, 'failed');
    expect(existsSync(path.join(shared, 'refused.txt'))).toBe(false);
    await shot(page, 'c12-shared-ro');

    // Stop, start, reset, erase.
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(() => computerState(page), { timeout: 60_000 }).toBe('stopped');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect.poll(() => computerState(page), { timeout: 120_000 }).toBe('running');
    await page.getByRole('button', { name: 'Computer actions' }).click();
    await page.getByRole('menuitem', { name: 'Reset…' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reset computer' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: 180_000 });
    await expect.poll(() => computerState(page), { timeout: 180_000 }).toMatch(/stopped|running/);
    await shot(page, 'c13-after-reset');
    await page.getByRole('button', { name: 'Computer actions' }).click();
    await page.getByRole('menuitem', { name: 'Erase…' }).click();
    const erase = page.getByRole('alertdialog');
    await erase.getByRole('textbox').fill('Iso');
    await erase.getByRole('button', { name: 'Erase computer' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: 180_000 });
    await expect.poll(() => computerState(page), { timeout: 180_000 }).toMatch(/stopped|running/);

    // Quit while the computer is being prepared again, then come back.
    await send(page, 'hello once more');
    await app.close();
    ({ app, page } = await launch({ dataDir, engine: 'host', env }));
    await page.getByTestId('bot-item').first().click();
    await send(page, 'hello after quitting');
    // The erased computer lost the agent's session: Kozmo gives it the conversation as context.
    await expect(lastBotMessage(page)).toContainText('Earlier in this conversation', {
      timeout: 180_000,
    });
    await expect(lastBotMessage(page)).toContainText('hello after quitting');
    await shot(page, 'c14-after-relaunch');

    // Archive, restore, delete: nothing of the bot is left on the engine.
    const owner = installationIdOf(dataDir);
    await deleteFirstBot(page, 'Iso');
    await expect.poll(() => objectsOf(owner).filter((n) => !n.endsWith('tools'))).toEqual([]);
    await app.close();
  } finally {
    removeDataDir(dataDir);
    rmSync(shared, { recursive: true, force: true });
  }
});

/** Archives the first bot, restores it from Settings, then deletes it with its files. */
async function deleteFirstBot(page: Page, name: string): Promise<void> {
  await page.getByTestId('bot-item').first().click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: `Edit ${name}` }).click();
  const editor = page.getByRole('dialog', { name: `Edit ${name}` });
  await editor.getByRole('tab', { name: 'Archive or delete' }).click();
  await editor.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByTestId('bot-item')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('bot-item')).toHaveCount(1);
  await page.getByTestId('bot-item').first().click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: `Edit ${name}` }).click();
  await editor.getByRole('tab', { name: 'Archive or delete' }).click();
  await editor.getByRole('button', { name: 'Delete…' }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('checkbox').check();
  await confirm.getByRole('textbox').fill(name);
  await confirm.getByRole('button', { name: `Delete ${name}` }).click();
  await expect(page.getByTestId('bot-item')).toHaveCount(0);
}
