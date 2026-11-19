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

test('an agent crash fails the turn with a plain notice, and the next message works', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    await createBot(page, 'Crashy');
    await send(page, 'crash');
    await waitForTurnState(page, 'failed');
    await expect(page.getByTestId('notice').last()).toHaveText(
      'The bot’s agent program stopped unexpectedly.',
    );
    await send(page, 'hello again');
    await expect(lastBotMessage(page)).toHaveText('You said: hello again');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('an agent that ignores cancel is stopped after the grace period', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir, env: { KOZMO_CANCEL_GRACE_MS: '1000' } });
    await createBot(page, 'Stubborn');
    await send(page, 'hang');
    await expect(lastBotMessage(page)).toHaveText('I will now stop responding. ');
    await waitForTurnState(page, 'running');
    await page.getByTestId('stop').click();
    await waitForTurnState(page, 'cancelled');
    await expect(page.getByTestId('notice').last()).toHaveText(
      'The bot did not stop in time, so Kozmo stopped its program.',
    );
    await send(page, 'still there?');
    await expect(lastBotMessage(page)).toHaveText('You said: still there?');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('an agent that goes silent fails the turn', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir, env: { KOZMO_INACTIVITY_MS: '1500' } });
    await createBot(page, 'Silent');
    await send(page, 'hang');
    await waitForTurnState(page, 'failed');
    await expect(page.getByTestId('notice').last()).toHaveText(
      'The bot’s agent program stopped responding.',
    );
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('the interface cannot navigate away or open windows, and links go to the system browser', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir });
    // Record instead of opening a real browser.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as unknown as { opened: string[] }).opened = opened;
      shell.openExternal = (url: string) => {
        opened.push(url);
        return Promise.resolve();
      };
    });
    const before = page.url();
    await page.evaluate(() => {
      const win = globalThis as unknown as { location: { href: string } };
      win.location.href = 'https://example.com/navigated';
    });
    await page.waitForTimeout(500);
    expect(page.url()).toBe(before);
    const blocked = await page.evaluate(() => {
      const win = globalThis as unknown as { open: (url: string) => unknown };
      return win.open('https://example.com/popup') === null;
    });
    expect(blocked).toBe(true);
    await page.evaluate(() => {
      const win = globalThis as unknown as { open: (url: string) => unknown };
      win.open('file:///etc/passwd');
    });
    await page.waitForTimeout(300);
    expect(app.windows()).toHaveLength(1);
    const opened = await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
    expect(opened).toEqual(['https://example.com/navigated', 'https://example.com/popup']);
    // The Content-Security-Policy blocks inline scripts and remote resources.
    const csp = await page.evaluate(async () => {
      const win = globalThis as unknown as Record<string, unknown>;
      const script = document.createElement('script');
      script.textContent = 'globalThis.inlineRan = true;';
      document.head.append(script);
      const fetched = await fetch('https://example.com/').then(
        () => 'loaded',
        () => 'blocked',
      );
      return { inlineRan: win['inlineRan'] === true, fetched };
    });
    expect(csp).toEqual({ inlineRan: false, fetched: 'blocked' });
    // No Node in the page, and only the bridge is exposed.
    const globals = await page.evaluate(() => {
      const win = globalThis as unknown as Record<string, unknown>;
      return {
        require: typeof win['require'],
        process: typeof win['process'],
        bridge: Object.keys(win['kozmo'] as object).sort(),
      };
    });
    expect(globals).toEqual({
      require: 'undefined',
      process: 'undefined',
      bridge: ['invoke', 'subscribe'],
    });
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
