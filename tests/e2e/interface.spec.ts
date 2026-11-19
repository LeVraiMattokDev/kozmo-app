/**
 * The interface on the real app with the fake agent and local computers: no container engine
 * is needed (the app is pointed at a socket where nothing answers).
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  activeView,
  answerDialogs,
  createBot,
  fakeKeychain,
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
} from './app';

test('first run without a container engine explains what was tried and how to get one', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir, keepFirstRun: true });
    const firstRun = page.getByTestId('first-run');
    await expect(firstRun).toBeVisible();
    const card = firstRun.getByTestId('engine-card');
    await expect(card).toHaveAttribute('data-state', /missing|error/);
    await expect(card).toContainText('No container engine found');
    await card.getByText('Where Kozmo looked').click();
    await expect(card.getByTestId('engine-attempts')).toContainText('Your setting');
    await expect(card.getByRole('button', { name: /Get / }).first()).toBeVisible();
    await shot(page, '01-first-run-no-engine');
    // Without an engine, the next steps still work: connect, then a bot on this machine.
    await firstRun
      .getByRole('button', { name: /Continue|Skip this step|Next/ })
      .first()
      .click();
    await shot(page, '02-first-run-connect');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('every fake scenario on a local computer, with computer paths everywhere', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    await createBot(page, 'Ada', 'ask');
    const view = activeView(page);

    await send(page, 'stream words=120 delay=5');
    await waitForTurnState(page, 'completed');
    await expect(lastBotMessage(page)).toContainText('Report');

    await send(page, 'think');
    await waitForTurnState(page, 'completed');
    await expect(view.getByTestId('thought').last()).toBeVisible();

    await send(page, 'plan');
    await waitForTurnState(page, 'completed');
    await expect(view.getByTestId('plan').last()).toBeVisible();
    await shot(page, '10-local-think-plan');

    await send(page, 'tools');
    await waitForTurnState(page, 'completed');
    await view.getByTestId('tool-group').last().getByRole('button').first().click();
    const edit = view.locator('[data-testid="tool-call"][data-kind="edit"]').last();
    await edit.getByRole('button').first().click();
    await expect(edit).toContainText('/src/app.ts');
    await shot(page, '11-local-tools-diff');

    // Paths the agent names with this machine's folder are shown as computer paths.
    await send(page, 'paths');
    await waitForTurnState(page, 'completed');
    await expect(lastBotMessage(page)).toHaveText('I changed /src/app.ts in /. See /src/app.ts.');
    const html = await page.content();
    expect(html).not.toContain(dataDir);
    await shot(page, '12-local-paths');

    // An approval answered from the keyboard.
    await send(page, 'permission');
    const approval = view.getByTestId('approval').last();
    await expect(approval).toHaveAttribute('data-state', 'pending');
    await shot(page, '13-local-approval');
    await page.keyboard.press('y');
    await expect(approval).toHaveAttribute('data-state', 'answered');
    await waitForTurnState(page, 'completed');
    // The approval folds up; the transcript keeps following the reply.
    await expect(view.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0);

    await send(page, 'files name=notes.txt');
    await waitForTurnState(page, 'completed');

    await send(page, 'error');
    await waitForTurnState(page, 'failed');
    await expect(lastNotice(page)).toBeVisible();

    await send(page, 'crash');
    await waitForTurnState(page, 'failed');
    await send(page, 'hello again');
    await waitForTurnState(page, 'completed');
    await expect(lastBotMessage(page)).toHaveText('You said: hello again');

    await send(page, 'hang');
    await expect(lastBotMessage(page)).toBeVisible();
    await view.getByRole('button', { name: 'Stop Ada' }).click();
    await waitForTurnState(page, 'cancelled');
    await shot(page, '14-local-error-crash-hang');

    // The computer panel: Activity, then Files with the file the bot wrote.
    const activity = await openComputer(page, 'Activity');
    await expect(activity.getByRole('list', { name: 'Activity' })).toBeVisible();
    await expect(activity).not.toContainText(dataDir);
    await shot(page, '15-local-activity');
    const files = await openComputer(page, 'Files');
    const tree = files.getByRole('tree', { name: 'Files' });
    await expect(tree.getByRole('treeitem', { name: /notes\.txt/ })).toBeVisible();
    await expect(files).not.toContainText(dataDir);
    await shot(page, '16-local-files');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('files on a local computer: preview, new folder, rename, upload, download, delete', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    await createBot(page, 'Bo', 'full');
    await send(page, 'files name=hello.md');
    await waitForTurnState(page, 'completed');
    const files = await openComputer(page, 'Files');
    const tree = files.getByRole('tree', { name: 'Files' });

    await tree.getByRole('treeitem', { name: /hello\.md/ }).click();
    await expect(files.getByRole('button', { name: 'Back to files' })).toBeVisible();
    await shot(page, '20-files-preview');
    await files.getByRole('button', { name: 'Back to files' }).click();

    await files.getByRole('button', { name: 'New folder' }).click();
    const nameDialog = page.getByRole('dialog', { name: 'New folder' });
    await nameDialog.getByRole('textbox', { name: 'Name' }).fill('drafts');
    await nameDialog.getByRole('button', { name: 'Create folder' }).click();
    await expect(tree.getByRole('treeitem', { name: /drafts/ })).toBeVisible();

    const item = tree.getByRole('treeitem', { name: /hello\.md/ });
    await item.hover();
    await item.getByRole('button', { name: 'Actions for hello.md' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename hello.md' });
    await rename.getByRole('textbox', { name: 'Name' }).fill('renamed.md');
    await rename.getByRole('button', { name: 'Rename' }).click();
    await expect(tree.getByRole('treeitem', { name: /renamed\.md/ })).toBeVisible();

    const upload = path.join(dataDir, 'upload-me.txt');
    writeFileSync(upload, 'from this machine\n');
    await answerDialogs(app, { open: [upload] });
    await files.getByRole('button', { name: 'Upload files here' }).click();
    await expect(tree.getByRole('treeitem', { name: /upload-me\.txt/ })).toBeVisible();

    const saved = path.join(dataDir, 'downloaded.md');
    await answerDialogs(app, { save: saved });
    const renamed = tree.getByRole('treeitem', { name: /renamed\.md/ });
    await renamed.hover();
    await renamed.getByRole('button', { name: 'Actions for renamed.md' }).click();
    await page.getByRole('menuitem', { name: 'Download' }).click();
    await expect.poll(() => existsSync(saved)).toBe(true);
    expect(readFileSync(saved, 'utf8').length).toBeGreaterThan(0);

    const uploaded = tree.getByRole('treeitem', { name: /upload-me\.txt/ });
    await uploaded.hover();
    await uploaded.getByRole('button', { name: 'Actions for upload-me.txt' }).click();
    await page.getByRole('menuitem', { name: 'Delete…' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(tree.getByRole('treeitem', { name: /upload-me\.txt/ })).toHaveCount(0);
    await shot(page, '21-files-after-actions');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('a terminal on a local computer runs lines in the bot’s folder', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    await createBot(page, 'Cy', 'ask');
    const terminal = await openComputer(page, 'Terminal');
    const screen = terminal.getByTestId('terminal');
    await expect(screen).toBeVisible();
    await screen.click();
    await page.keyboard.type('echo kozmo-$((40+2))');
    await page.keyboard.press('Enter');
    await expect.poll(() => terminalText(terminal)).toContain('kozmo-42');
    await shot(page, '22-local-terminal');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('connections: each provider explains how it connects, and keys can be added and removed', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    await page.getByRole('button', { name: 'Connections' }).click();
    const cards = page.getByTestId('provider-card');
    await expect(cards.first()).toBeVisible();
    await shot(page, '30-connections');
    const opencode = page.getByRole('listitem', { name: 'OpenCode' });
    await expect(opencode.getByTestId('connection-status')).toHaveText('Works without signing in');
    const claude = page.getByRole('listitem', { name: 'Claude Code' });
    // Signing in with a subscription runs in a container: without an engine it says so.
    await expect(claude.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    await expect(claude).toContainText('signing in needs the container engine');

    // Without a keychain the key is refused with a plain explanation.
    await claude.getByRole('button', { name: 'Add key' }).click();
    await claude.getByLabel('Anthropic API key').fill('sk-ant-api03-not-a-real-key-000000');
    await claude.getByRole('button', { name: 'Save key' }).click();
    await expect(claude.getByText(/keychain/i).first()).toBeVisible();
    await shot(page, '31-connections-no-keychain');

    // With one, the key is kept and the provider reads "signed in, not verified yet".
    await fakeKeychain(app);
    await claude.getByRole('button', { name: 'Save key' }).click();
    await expect(claude.getByTestId('connection-status')).toHaveText('Signed in, not verified yet');
    await shot(page, '32-connections-key-unverified');
    await claude.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click();
    await expect(claude.getByTestId('connection-status')).toHaveText('Not connected');

    // A pasted subscription token, where the provider gives one.
    await claude.getByRole('button', { name: 'Paste a token' }).click();
    await claude.getByLabel('Token from Claude Code').fill('not a token');
    await claude.getByRole('button', { name: 'Save token' }).click();
    await expect(claude.getByText('That does not look like a Claude Code token.')).toBeVisible();
    await claude.getByLabel('Token from Claude Code').fill(`sk-ant-oat01-${'x'.repeat(48)}`);
    await claude.getByRole('button', { name: 'Save token' }).click();
    await expect(claude.getByTestId('connection-status')).toHaveText('Signed in, not verified yet');
    await claude.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click();
    await expect(claude.getByTestId('connection-status')).toHaveText('Not connected');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('the bot editor offers only what each agent supports', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    await page
      .getByRole('navigation', { name: 'Team' })
      .getByRole('button', { name: 'New bot' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'New bot' });
    // No engine: the isolated computer cannot be chosen, this machine is.
    await expect(dialog.getByRole('radio', { name: /^Its own computer/ })).toBeDisabled();
    await dialog.getByRole('combobox', { name: 'Agent' }).click();
    await page.getByRole('option', { name: /^Pi/ }).click();
    await expect(dialog.getByRole('radio', { name: /^Asks first/ })).toBeDisabled();
    await expect(dialog.getByRole('radio', { name: /^Works on its own/ })).toBeChecked();
    await expect(dialog.getByTestId('autonomy-limit')).toContainText('always works on its own');
    await expect(dialog.getByTestId('local-install')).toBeVisible();
    await shot(page, '40-editor-pi-local');
    await dialog.getByRole('combobox', { name: 'Agent' }).click();
    await page.getByRole('option', { name: /^Codex/ }).click();
    await expect(dialog.getByRole('radio', { name: /^Asks first/ })).toBeEnabled();
    await shot(page, '41-editor-codex-local');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('two bots work at once; the order of the team, a turn and a terminal survive a restart', async () => {
  const dataDir = newDataDir();
  try {
    let { app, page } = await launch({ dataDir });
    await createBot(page, 'One', 'full');
    await createBot(page, 'Two', 'full');
    await send(page, 'slow seconds=30');
    await page.getByTestId('bot-item').first().click();
    await send(page, 'slow seconds=30');
    await expect(page.getByTestId('bot-item').nth(0)).toHaveAttribute('data-activity', 'working');
    await expect(page.getByTestId('bot-item').nth(1)).toHaveAttribute('data-activity', 'working');
    await shot(page, '50-two-bots-working');

    // Move Two above One with the keyboard.
    await page.getByTestId('bot-item').nth(1).focus();
    await page.keyboard.press('Alt+Shift+ArrowUp');
    await expect(page.getByTestId('bot-item').nth(0)).toContainText('Two');

    // A terminal open, both turns running: quit and relaunch.
    await openComputer(page, 'Terminal');
    await app.close();
    ({ app, page } = await launch({ dataDir }));
    await expect(page.getByTestId('bot-item').nth(0)).toContainText('Two');
    await page.getByTestId('bot-item').nth(0).click();
    // The interrupted turn ended with a plain notice instead of spinning forever.
    await expect(activeView(page).getByTestId('turn-state')).not.toHaveAttribute(
      'data-state',
      /running|queued/,
    );
    await shot(page, '51-after-restart');
    await send(page, 'hello after restart');
    await waitForTurnState(page, 'completed');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
