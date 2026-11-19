import { expect, test } from '@playwright/test';
import {
  activeView,
  createBot,
  lastBotMessage,
  launch,
  newDataDir,
  removeDataDir,
  send,
  waitForTurnState,
} from './app';

test('create a bot, converse with tools and an approval, cancel, and find everything after a restart', async () => {
  const dataDir = newDataDir();
  try {
    let { app, page } = await launch({ dataDir });

    await createBot(page, 'Ada');
    await expect(page.getByTestId('bot-item')).toHaveCount(1);

    // A plain streamed reply.
    await send(page, 'hello Kozmo');
    await expect(lastBotMessage(page)).toHaveText('You said: hello Kozmo');
    await waitForTurnState(page, 'completed');

    // Tool calls of every kind, with terminal output from the bot's computer.
    await send(page, 'tools');
    await waitForTurnState(page, 'completed');
    const view = activeView(page);
    // The calls fold into one summary line that opens to show each one.
    await view.getByTestId('tool-group').last().getByRole('button').first().click();
    await expect(view.getByTestId('tool-call')).toHaveCount(9);
    const run = view.locator('[data-testid="tool-call"][data-kind="execute"]');
    await run.getByRole('button', { name: /Run a script/ }).click();
    await expect(run.getByTestId('terminal-output')).toContainText('hello from the terminal');
    await expect(lastBotMessage(page)).toContainText('exited with 2');

    // An approval: the bot waits, the person allows.
    await send(page, 'permission');
    const approval = activeView(page).getByTestId('approval');
    await expect(approval).toHaveAttribute('data-state', 'pending');
    await expect(page.getByTestId('bot-item')).toHaveAttribute('data-activity', 'waiting');
    await approval.getByRole('button', { name: 'Allow once' }).click();
    await expect(lastBotMessage(page)).toHaveText('Permission granted (allow).');
    await expect(approval).toHaveAttribute('data-state', 'answered');
    await expect(page.getByTestId('bot-item')).toHaveAttribute('data-activity', 'idle');

    // Cancel a slow reply.
    await send(page, 'slow seconds=60');
    await expect(lastBotMessage(page)).toContainText('word2');
    await activeView(page).getByRole('button', { name: 'Stop Ada' }).click();
    await waitForTurnState(page, 'cancelled');
    const itemCount = await activeView(page).getByTestId('transcript').getAttribute('data-items');

    await app.close();

    // Everything is still there after a restart, and the agent session is loaded again.
    ({ app, page } = await launch({ dataDir }));
    await page.getByTestId('bot-item').first().click();
    await expect(page.getByTestId('bot-title')).toHaveText('Ada');
    await expect(activeView(page).getByTestId('transcript')).toHaveAttribute(
      'data-items',
      itemCount ?? '',
    );
    await expect(page.getByTestId('conversation-title')).toHaveText('hello Kozmo');
    await send(page, 'remember');
    await expect(lastBotMessage(page)).toHaveText(/This session has \d+ earlier prompts\./);
    await waitForTurnState(page, 'completed');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
