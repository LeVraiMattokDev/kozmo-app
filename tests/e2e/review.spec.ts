/**
 * Interface behaviours found wrong in review, each checked on the real app with the fake agent
 * and a local computer.
 */
import { expect, test, type Page } from '@playwright/test';
import {
  activeView,
  createBot,
  launch,
  newDataDir,
  removeDataDir,
  send,
  waitForTurnState,
} from './app';

function transcript(page: Page) {
  return activeView(page).getByTestId('transcript');
}

async function scrollState(page: Page): Promise<{ top: number; max: number }> {
  return transcript(page).evaluate((element) => ({
    top: element.scrollTop,
    max: element.scrollHeight - element.clientHeight,
  }));
}

test('a small scroll up while the bot writes stops following, and a short conversation never offers to jump', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    await createBot(page, 'Ada', 'ask');

    // Nothing to scroll: turning the wheel up must not claim there is something newer below.
    await send(page, 'hello');
    await waitForTurnState(page, 'completed');
    const box = await transcript(page).boundingBox();
    if (!box) throw new Error('No transcript on screen');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(300);
    await expect(page.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0);

    // A long reply: once it overflows, scroll up by a few pixels while it still streams.
    await send(page, 'stream words=1500 delay=20 chunk=3');
    await expect
      .poll(async () => (await scrollState(page)).max, { timeout: 20_000 })
      .toBeGreaterThan(400);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -12);
    await page.waitForTimeout(400);
    const after = await scrollState(page);
    await page.waitForTimeout(1200);
    const later = await scrollState(page);
    expect(later.max).toBeGreaterThan(after.max);
    expect(Math.abs(later.top - after.top)).toBeLessThan(2);
    await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible();

    // Jumping follows the bottom again.
    await page.getByRole('button', { name: 'Jump to latest' }).click();
    await page.waitForTimeout(800);
    const pinned = await scrollState(page);
    expect(pinned.max - pinned.top).toBeLessThan(2);
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('sending a message after scrolling up to read brings the conversation to its end', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    await createBot(page, 'Ada', 'ask');
    await send(page, 'stream words=600 delay=1 chunk=20');
    await waitForTurnState(page, 'completed');
    await transcript(page).evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible();
    await send(page, 'hello');
    await waitForTurnState(page, 'completed');
    await expect
      .poll(async () => {
        const state = await scrollState(page);
        return state.max - state.top;
      })
      .toBeLessThan(2);
    await expect(page.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0);
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
