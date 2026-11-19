import { expect, test } from '@playwright/test';
import {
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
    await expect(page.getByTestId('tool-call')).toHaveCount(9);
    await expect(
      page.locator(
        '[data-testid="tool-call"][data-kind="execute"] [data-testid="terminal-output"]',
      ),
    ).toContainText('hello from the terminal');
    await expect(lastBotMessage(page)).toContainText('exited with 2');

    // An approval: the bot waits, the person allows.
    await send(page, 'permission');
    await expect(page.getByTestId('approval')).toHaveAttribute('data-state', 'pending');
    await expect(page.getByTestId('bot-item')).toHaveAttribute('data-activity', 'waiting');
    await page.getByRole('button', { name: 'Allow once' }).click();
    await expect(lastBotMessage(page)).toHaveText('Permission granted (allow).');
    await expect(page.getByTestId('approval')).toHaveAttribute('data-state', 'answered');
    await expect(page.getByTestId('bot-item')).toHaveAttribute('data-activity', 'idle');

    // Cancel a slow reply.
    await send(page, 'slow seconds=60');
    await expect(lastBotMessage(page)).toContainText('word2');
    await page.getByTestId('stop').click();
    await waitForTurnState(page, 'cancelled');
    const itemCount = await page.getByTestId('item').count();

    await app.close();

    // Everything is still there after a restart, and the agent session is loaded again.
    ({ app, page } = await launch({ dataDir }));
    await page.getByTestId('bot-item').first().click();
    await expect(page.getByTestId('bot-title')).toHaveText('Ada');
    await expect(page.getByTestId('item')).toHaveCount(itemCount);
    await expect(page.getByTestId('conversation-select').locator('option:checked')).toHaveText(
      'hello Kozmo',
    );
    await send(page, 'remember');
    await expect(lastBotMessage(page)).toHaveText(/This session has \d+ earlier prompts\./);
    await waitForTurnState(page, 'completed');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
