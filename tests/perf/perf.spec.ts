/**
 * Performance harness: measures the budgets in docs/ARCHITECTURE.md against the built app (or
 * a packaged one with KOZMO_PERF_EXECUTABLE) with a 2,000-item conversation.
 *
 * It reports rather than fails for now: results go to the console and to
 * test-results/perf.json. Set KOZMO_PERF_ENFORCE=1 to fail on a missed budget.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Item } from '../../src/shared/model';
import { Database } from '../../src/main/storage/database';
import { Store } from '../../src/main/storage/store';
import { launch, newDataDir, removeDataDir } from '../e2e/app';

const ITEMS = 2000;

interface Result {
  name: string;
  budget: string;
  measured: string;
  withinBudget: boolean;
}

function seed(dataDir: string): void {
  const store = new Store(Database.open(path.join(dataDir, 'kozmo.db')));
  const now = Date.now();
  const computerFolder = path.join(dataDir, 'computers', 'perf');
  mkdirSync(computerFolder, { recursive: true });
  store.transaction(() => {
    store.insertComputer({
      id: 'perf-computer',
      botId: 'perf-bot',
      kind: 'local',
      state: 'stopped',
      image: null,
      localPath: computerFolder,
      localPathOwned: true,
      homePath: '/',
      sharedFolders: [],
      error: null,
      createdAt: now,
    });
    store.insertBot({
      id: 'perf-bot',
      name: 'Perf',
      avatar: { body: 'round', face: 'focus', palette: 'iris', accessory: 'none' },
      role: 'Load',
      instructions: '',
      providerId: 'fake',
      model: null,
      autonomy: 'full',
      computerId: 'perf-computer',
      agentCommand: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    });
    for (const [id, title, updatedAt] of [
      ['long', 'Long conversation', now],
      ['short', 'Short conversation', now - 1000],
    ] as const) {
      store.insertConversation({
        id,
        botId: 'perf-bot',
        title,
        titleIsCustom: true,
        agentSessionId: null,
        createdAt: now,
        updatedAt,
        archivedAt: null,
      });
    }
  });
  const paragraph =
    'The bot read the files, ran the tests and wrote a summary of what changed and why it matters for the next release. ';
  const items: Item[] = [];
  for (let seq = 0; seq < ITEMS; seq++) {
    const base = {
      id: `long-${seq}`,
      conversationId: 'long',
      turnId: `turn-${Math.floor(seq / 4)}`,
      seq,
      createdAt: now,
    };
    switch (seq % 4) {
      case 0:
        items.push({
          ...base,
          type: 'user-message',
          text: `Question number ${seq}: what should we do next?`,
        });
        break;
      case 1:
        items.push({ ...base, type: 'thought', text: 'Thinking about the files involved.' });
        break;
      case 2:
        items.push({
          ...base,
          type: 'tool-call',
          toolCallId: `tool-${seq}`,
          kind: 'execute',
          title: 'Run npm test',
          status: 'completed',
          input: 'npm test',
          output: null,
          diffs: [],
          terminalOutput: '12 passed\n',
          locations: [],
          truncated: false,
        });
        break;
      default:
        items.push({
          ...base,
          type: 'bot-message',
          text: `## Answer ${seq}\n\n${paragraph.repeat(4)}`,
        });
    }
  }
  store.saveItems(items, now);
  store.saveItems(
    [
      {
        id: 'short-0',
        conversationId: 'short',
        turnId: 'short-turn',
        seq: 0,
        createdAt: now,
        type: 'user-message',
        text: 'Hi',
      },
    ],
    now,
  );
  store.db.close();
}

/** Time from `action` to the next frame after `done()` becomes true, in the page. */
async function timeToFrame(page: Page, action: string): Promise<number> {
  return page.evaluate(async (script) => {
    const start = performance.now();
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the harness passes small scripts.
    const done = new Function(script) as () => (() => boolean) | undefined;
    const check = done();
    await new Promise<void>((resolve) => {
      const poll = (): void => {
        if (!check || check()) resolve();
        else requestAnimationFrame(poll);
      };
      poll();
    });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return performance.now() - start;
  }, action);
}

/** Collects frame intervals while `during` runs. */
async function frameIntervals(page: Page, during: () => Promise<void>): Promise<number[]> {
  await page.evaluate(() => {
    const w = globalThis as unknown as { __frames: number[]; __recording: boolean };
    w.__frames = [];
    w.__recording = true;
    let last = performance.now();
    const tick = (now: number): void => {
      w.__frames.push(now - last);
      last = now;
      if (w.__recording) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await during();
  return page.evaluate(() => {
    const w = globalThis as unknown as { __frames: number[]; __recording: boolean };
    w.__recording = false;
    return w.__frames.slice(1);
  });
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};
const round = (n: number): number => Math.round(n * 10) / 10;

test('performance budgets with a 2,000-item conversation', async () => {
  const dataDir = newDataDir();
  const results: Result[] = [];
  try {
    seed(dataDir);
    const started = Date.now();
    const executablePath = process.env['KOZMO_PERF_EXECUTABLE'];
    const { app, page } = await launch({ dataDir, ...(executablePath ? { executablePath } : {}) });
    await page.waitForFunction(() => performance.getEntriesByName('kozmo:interactive').length > 0);
    const interactiveAt = await page.evaluate(() => {
      const mark = performance.getEntriesByName('kozmo:interactive')[0];
      return performance.timeOrigin + (mark?.startTime ?? 0);
    });
    const firstFrame = interactiveAt - started;
    results.push({
      name: 'Window to first interactive frame',
      budget: '1000 ms',
      measured: `${round(firstFrame)} ms`,
      withinBudget: firstFrame <= 1000,
    });

    // Open the bot: loads the long conversation (its most recent page of items).
    const openBot = await timeToFrame(
      page,
      `document.querySelector('[data-testid="bot-item"]').click();
       return () => document.querySelectorAll('[data-testid="item"]').length >= 200;`,
    );
    results.push({
      name: 'Opening a bot with 2,000 items (first page rendered)',
      budget: '50 ms',
      measured: `${round(openBot)} ms`,
      withinBudget: openBot <= 50,
    });

    // Switch between the two conversations a few times (both already loaded after the first round).
    const switches: number[] = [];
    for (const target of ['short', 'long', 'short', 'long', 'short', 'long']) {
      switches.push(
        await timeToFrame(
          page,
          `const select = document.querySelector('[data-testid="conversation-select"]');
           select.value = '${target}';
           select.dispatchEvent(new Event('change', { bubbles: true }));
           return () => document.querySelectorAll('[data-testid="item"]').length ${target === 'short' ? '=== 1' : '>= 200'};`,
        ),
      );
    }
    const warmSwitch = Math.max(...switches.slice(2));
    results.push({
      name: 'Switching conversation (worst of warm switches)',
      budget: '50 ms',
      measured: `${round(warmSwitch)} ms (all: ${switches.map(round).join(', ')})`,
      withinBudget: warmSwitch <= 50,
    });

    // Scrolling the transcript to the top in steps, one per frame.
    const scrollFrames = await frameIntervals(page, async () => {
      await page.evaluate(async () => {
        const scroller = document.querySelector('[data-testid="transcript"]');
        if (!scroller) return;
        for (let i = 0; i < 120; i++) {
          scroller.scrollBy(0, -400);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      });
    });
    const scrollMax = Math.max(...scrollFrames);
    results.push({
      name: 'Scrolling the transcript',
      budget: 'no frame over 32 ms',
      measured: `max ${round(scrollMax)} ms, median ${round(median(scrollFrames))} ms over ${scrollFrames.length} frames`,
      withinBudget: scrollMax <= 32,
    });

    // Typing in the composer.
    const keystrokes = await page.evaluate(async () => {
      const input = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]');
      if (!input) return { handling: [], toFrame: [] };
      const handling: number[] = [];
      const toFrame: number[] = [];
      // React only sees a change made through the prototype's setter (its value tracker).
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the element as `this`.
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      for (const char of 'performance budgets are tested') {
        // Start right after a frame, as a real keystroke would land at a random point in one.
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const start = performance.now();
        setter?.call(input, input.value + char);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        handling.push(performance.now() - start);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        toFrame.push(performance.now() - start);
      }
      setter?.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { handling, toFrame };
    });
    const typingMax = Math.max(...keystrokes.handling);
    results.push({
      name: 'Typing in the composer (work per keystroke; time to next frame)',
      budget: '16 ms',
      measured: `work max ${round(typingMax)} ms, median ${round(median(keystrokes.handling))} ms; next frame max ${round(Math.max(...keystrokes.toFrame))} ms`,
      withinBudget: typingMax <= 16,
    });

    // Streaming a long reply into the 2,000-item conversation.
    const streamFrames = await frameIntervals(page, async () => {
      await page.getByTestId('composer-input').fill('stream words=2000 delay=8 chunk=2');
      await page.getByTestId('send').click();
      await expect(page.getByTestId('turn-state')).toHaveAttribute('data-state', 'completed', {
        timeout: 60_000,
      });
    });
    const streamMax = Math.max(...streamFrames);
    const streamMedian = median(streamFrames);
    const over32 = streamFrames.filter((f) => f > 32).length;
    results.push({
      name: 'Streaming a reply',
      budget: 'no frame over 32 ms, median at display rate',
      measured: `max ${round(streamMax)} ms, median ${round(streamMedian)} ms, ${over32} of ${streamFrames.length} frames over 32 ms`,
      withinBudget: streamMax <= 32 && streamMedian <= 17.5,
    });

    await app.close();
  } finally {
    removeDataDir(dataDir);
    mkdirSync('test-results', { recursive: true });
    writeFileSync(path.join('test-results', 'perf.json'), JSON.stringify(results, null, 2));
    console.table(results);
  }
  for (const result of results) {
    test.info().annotations.push({
      type: result.withinBudget ? 'within budget' : 'OVER BUDGET',
      description: `${result.name}: ${result.measured} (budget ${result.budget})`,
    });
  }
  if (process.env['KOZMO_PERF_ENFORCE'] === '1') {
    expect(results.filter((r) => !r.withinBudget)).toEqual([]);
  }
});
