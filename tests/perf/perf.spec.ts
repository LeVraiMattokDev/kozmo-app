/**
 * Performance harness: measures the budgets in docs/ARCHITECTURE.md against the built app (or
 * a packaged one with KOZMO_PERF_EXECUTABLE) with 2,000-item conversations.
 *
 * Results go to the console and to test-results/perf.json. Set KOZMO_PERF_ENFORCE=1 to fail on
 * a missed budget.
 *
 * Switch times are measured from the input event to the next frame painted after the new
 * content is in the page, inside the renderer, so they include React's work, layout and paint.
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

const paragraph =
  'The bot read the files, ran the tests and wrote a summary of what changed and why it matters for the next release. ';

function longTranscript(conversationId: string, now: number): Item[] {
  const items: Item[] = [];
  for (let seq = 0; seq < ITEMS; seq++) {
    const base = {
      id: `${conversationId}-${seq}`,
      conversationId,
      turnId: `${conversationId}-turn-${Math.floor(seq / 4)}`,
      seq,
      createdAt: now - (ITEMS - seq) * 1000,
    };
    switch (seq % 4) {
      case 0:
        items.push({
          ...base,
          type: 'user-message',
          text: `Question number ${seq}: what should we do next?`,
          author: null,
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
          text:
            seq % 12 === 3
              ? `## Answer ${seq}\n\n${paragraph.repeat(2)}\n\n\`\`\`ts\nexport const answer${seq} = ${seq};\n\`\`\`\n\n- one point\n- another point`
              : `## Answer ${seq}\n\n${paragraph.repeat(4)}`,
        });
    }
  }
  return items;
}

/** Three bots: two with a 2,000-item conversation, and a small one. */
function seed(dataDir: string): void {
  const store = new Store(Database.open(path.join(dataDir, 'kozmo.db')));
  const now = Date.now();
  const bots = [
    { id: 'perf-a', name: 'Perf', palette: 'iris' as const },
    { id: 'perf-b', name: 'Second', palette: 'ember' as const },
    { id: 'perf-c', name: 'Third', palette: 'moss' as const },
  ];
  store.transaction(() => {
    bots.forEach((bot, index) => {
      const folder = path.join(dataDir, 'computers', bot.id);
      mkdirSync(folder, { recursive: true });
      store.insertComputer({
        id: `${bot.id}-computer`,
        botId: bot.id,
        kind: 'local',
        state: 'stopped',
        image: null,
        localPath: folder,
        localPathOwned: true,
        homePath: '/',
        sharedFolders: [],
        error: null,
        createdAt: now,
      });
      store.insertBot({
        id: bot.id,
        name: bot.name,
        avatar: { body: 'round', face: 'focus', palette: bot.palette, accessory: 'none' },
        role: 'Load',
        instructions: '',
        providerId: 'fake',
        model: null,
        autonomy: 'full',
        computerId: `${bot.id}-computer`,
        agentCommand: null,
        createdAt: now + index,
        updatedAt: now,
        archivedAt: null,
        position: index,
      });
    });
    for (const [id, botId, title, updatedAt] of [
      ['long', 'perf-a', 'Long conversation', now],
      ['short', 'perf-a', 'Short conversation', now - 1000],
      ['long-b', 'perf-b', 'Second long conversation', now],
      ['small-c', 'perf-c', 'Small conversation', now],
    ] as const) {
      store.insertConversation({
        id,
        botId,
        origin: null,
        title,
        titleIsCustom: true,
        agentSessionId: null,
        createdAt: now,
        updatedAt,
        archivedAt: null,
      });
    }
  });
  store.saveItems(longTranscript('long', now), now);
  store.saveItems(longTranscript('long-b', now), now);
  for (const conversationId of ['short', 'small-c']) {
    store.saveItems(
      [
        {
          id: `${conversationId}-0`,
          conversationId,
          turnId: `${conversationId}-turn`,
          seq: 0,
          createdAt: now,
          type: 'user-message',
          author: null,
          text: 'Hi',
        },
      ],
      now,
    );
  }
  store.db.close();
}

/**
 * Runs `action` (a function body) in the page, waits until `done` (returned by it) is true, then
 * returns the time from the start to the next frame.
 */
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

const FRAME_BUDGET_MS = 32;

/** Frames measured while something ran, with what Kozmo's renderer did during each long one. */
interface Frames {
  /** Time between consecutive frames (multiples of the display's refresh interval). */
  intervals: number[];
  /** Every interval over the budget, with the main thread's work in it (null: not in the trace). */
  long: { interval: number; mainThreadMs: number | null }[];
}

/**
 * Collects frame intervals while `during` runs, and traces the renderer meanwhile.
 *
 * A frame interval is a whole number of display refreshes, so at 60 Hz one frame that takes
 * 17 ms of work shows as 33.3 ms, as does a frame the compositor could not show in time
 * (without a GPU, Chromium rasterises and composites in software, and a frame can miss its
 * refresh while Kozmo's renderer is idle). The budget is about the frame Kozmo produces, so
 * each interval over it is checked against the trace: it counts against the budget when the
 * renderer's main thread spent more than the budget running tasks in it, or ran one task longer
 * than the budget across it (waiting for the compositor to take a commit is not work). An
 * interval missing from the trace counts too.
 */
async function frameIntervals(page: Page, during: () => Promise<void>): Promise<Frames> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Tracing.start', {
    traceConfig: {
      recordMode: 'recordAsMuchAsPossible',
      includedCategories: ['toplevel', 'cc', 'blink.user_timing'],
    },
    transferMode: 'ReturnAsStream',
    streamFormat: 'json',
  });
  await page.evaluate((budget) => {
    const w = globalThis as unknown as { __frames: number[]; __recording: boolean };
    w.__frames = [];
    w.__recording = true;
    let last = performance.now();
    const tick = (now: number): void => {
      w.__frames.push(now - last);
      if (now - last > budget && w.__frames.length > 1)
        performance.measure('kozmo-perf-long-frame', { start: last, end: now });
      last = now;
      if (w.__recording) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, FRAME_BUDGET_MS);
  await during();
  const intervals = await page.evaluate(() => {
    const w = globalThis as unknown as { __frames: number[]; __recording: boolean };
    w.__recording = false;
    return w.__frames.slice(1);
  });
  const complete = new Promise<string>((resolve) => {
    cdp.once('Tracing.tracingComplete', (event: { stream?: string }) =>
      resolve(event.stream ?? ''),
    );
  });
  await cdp.send('Tracing.end');
  const handle = await complete;
  let text = '';
  for (;;) {
    const chunk = await cdp.send('IO.read', { handle });
    text += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data;
    if (chunk.eof) break;
  }
  await cdp.send('IO.close', { handle });
  await cdp.detach();
  const work = mainThreadWork(text);
  const long = intervals
    .filter((interval) => interval > FRAME_BUDGET_MS)
    .map((interval, i) => ({ interval, mainThreadMs: work[i] ?? null }));
  return { intervals, long };
}

interface TraceEvent {
  name?: string;
  ph?: string;
  pid?: number;
  tid?: number;
  ts?: number;
  dur?: number;
  args?: { name?: string };
}

/**
 * For each long frame marked in the trace, in order: the renderer main thread's work for it, in
 * ms (its busy time in the interval, or its longest task overlapping the interval if longer).
 */
function mainThreadWork(json: string): number[] {
  const parsed = JSON.parse(json) as { traceEvents?: TraceEvent[] } | TraceEvent[];
  const events = Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? []);
  const starts = events.filter(
    (e) => e.name === 'kozmo-perf-long-frame' && (e.ph === 'b' || e.ph === 'S'),
  );
  const ends = events.filter(
    (e) => e.name === 'kozmo-perf-long-frame' && (e.ph === 'e' || e.ph === 'F'),
  );
  const renderer = starts[0]?.pid;
  const main = events.find(
    (e) => e.ph === 'M' && e.pid === renderer && e.args?.name === 'CrRendererMain',
  )?.tid;
  const onMain = (name: string): TraceEvent[] =>
    events.filter((e) => e.ph === 'X' && e.pid === renderer && e.tid === main && e.name === name);
  const tasks = onMain('ThreadControllerImpl::RunTask');
  const waits = onMain('LayerTreeHost::WaitForCommitCompletion');
  const within = (list: TraceEvent[], from: number, to: number): number =>
    list.reduce((sum, e) => {
      const start = Math.max(from, e.ts ?? 0);
      const end = Math.min(to, (e.ts ?? 0) + (e.dur ?? 0));
      return sum + Math.max(0, end - start);
    }, 0);
  return starts.map((start, i) => {
    const from = start.ts ?? 0;
    const to = ends[i]?.ts ?? from;
    // Frame times are aligned to refreshes, so a long task can straddle two intervals: count
    // the whole of any task that overlaps this one, as well as the work inside it.
    const longest = tasks
      .filter((e) => (e.ts ?? 0) < to && (e.ts ?? 0) + (e.dur ?? 0) > from)
      .reduce(
        (max, e) =>
          Math.max(max, (e.dur ?? 0) - within(waits, e.ts ?? 0, (e.ts ?? 0) + (e.dur ?? 0))),
        0,
      );
    return Math.max(within(tasks, from, to) - within(waits, from, to), longest) / 1000;
  });
}

/** The verdict and the text for a measurement of frames. */
function judgeFrames(frames: Frames): { ok: boolean; text: string } {
  const counted = frames.long.filter(
    (f) => f.mainThreadMs === null || f.mainThreadMs > FRAME_BUDGET_MS,
  );
  const detail = frames.long
    .map(
      (f) =>
        `${round(f.interval)} ms with ${f.mainThreadMs === null ? 'no trace' : `${round(f.mainThreadMs)} ms of main-thread work`}`,
    )
    .join(', ');
  return {
    ok: counted.length === 0,
    text: `max ${round(Math.max(...frames.intervals))} ms, median ${round(median(frames.intervals))} ms over ${frames.intervals.length} frames; ${frames.long.length} over ${FRAME_BUDGET_MS} ms${detail ? ` (${detail})` : ''}, ${counted.length} from Kozmo's work`,
  };
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};
const round = (n: number): number => Math.round(n * 10) / 10;

/** Page script: the visible conversation shows `conversationId` with its items rendered. */
const showing = (conversationId: string, minItems: number): string =>
  `return () => {
     const view = document.querySelector('[data-conversation="${conversationId}"][data-active="true"]');
     const transcript = view && view.querySelector('[data-testid="transcript"]');
     return !!transcript && transcript.dataset.loading === 'false' &&
       Number(transcript.dataset.items) >= ${minItems} &&
       transcript.querySelectorAll('[data-testid="item"]').length > 0;
   };`;

const clickBot = (name: string): string =>
  `[...document.querySelectorAll('[data-testid="bot-item"]')]
     .find((b) => b.getAttribute('aria-label')?.startsWith('${name}'))?.click();`;

const pressKey = (key: string, code: string, extra = ''): string =>
  `window.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', code: '${code}', ctrlKey: true, bubbles: true${extra} }));`;

test('performance budgets with 2,000-item conversations', async () => {
  const dataDir = newDataDir();
  const results: Result[] = [];
  const add = (name: string, budget: string, measured: string, ok: boolean): void => {
    results.push({ name, budget, measured, withinBudget: ok });
  };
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
    add(
      'Window to first interactive frame',
      '1000 ms',
      `${round(firstFrame)} ms`,
      firstFrame <= 1000,
    );

    // The app opens the first bot by itself; let it settle.
    await expect(page.getByTestId('bot-title')).toHaveText('Perf');
    await expect(
      page.locator('[data-conversation="long"][data-active="true"] [data-testid="transcript"]'),
    ).toHaveAttribute('data-loading', 'false');
    await page.waitForTimeout(800);

    // First visit of a bot with a 2,000-item conversation. Kozmo fetches what a switch needs in
    // idle time after start, so this is as fast as a later visit would be from the core.
    // Whether Kozmo had already prepared that conversation, hidden, in idle time.
    const prepared = (await page.locator('[data-conversation="long-b"]').count()) > 0;
    const coldBot = await timeToFrame(page, `${clickBot('Second')} ${showing('long-b', 100)}`);
    add(
      'Switching bot, first visit (2,000 items)',
      '50 ms',
      `${round(coldBot)} ms (prepared in idle time: ${prepared ? 'yes' : 'no'})`,
      coldBot <= 50,
    );

    // Warm switches back and forth: both conversations stay mounted, hidden.
    const warmBots: number[] = [];
    for (const [name, conversation] of [
      ['Perf', 'long'],
      ['Second', 'long-b'],
      ['Third', 'small-c'],
      ['Perf', 'long'],
      ['Second', 'long-b'],
      ['Perf', 'long'],
    ] as const) {
      warmBots.push(await timeToFrame(page, `${clickBot(name)} ${showing(conversation, 1)}`));
    }
    // Every switch counts, including the first visit of the small third bot.
    const warmBot = Math.max(...warmBots);
    add(
      'Switching bot (worst of six switches between visited bots)',
      '50 ms',
      `${round(warmBot)} ms (all: ${warmBots.map(round).join(', ')})`,
      warmBot <= 50,
    );

    // Conversation switches with Mod+] and Mod+[ (the first visit of "short" is cold).
    const conversationSwitches: number[] = [];
    for (const [key, code, target, min] of [
      [']', 'BracketRight', 'short', 1],
      ['[', 'BracketLeft', 'long', 100],
      [']', 'BracketRight', 'short', 1],
      ['[', 'BracketLeft', 'long', 100],
      [']', 'BracketRight', 'short', 1],
      ['[', 'BracketLeft', 'long', 100],
    ] as const) {
      conversationSwitches.push(
        await timeToFrame(page, `${pressKey(key, code)} ${showing(target, min)}`),
      );
    }
    const firstConversation = conversationSwitches[0] ?? 0;
    const warmConversation = Math.max(...conversationSwitches.slice(1));
    add(
      'Switching conversation, first visit',
      '50 ms',
      `${round(firstConversation)} ms`,
      firstConversation <= 50,
    );
    add(
      'Switching conversation (worst of warm switches)',
      '50 ms',
      `${round(warmConversation)} ms (all: ${conversationSwitches.map(round).join(', ')})`,
      warmConversation <= 50,
    );

    // Scrolling the transcript up in steps, one per frame; earlier pages load on the way.
    const scrollFrames = await frameIntervals(page, async () => {
      await page.evaluate(async () => {
        const scroller = document.querySelector(
          '[data-conversation][data-active="true"] [data-testid="transcript"]',
        );
        if (!scroller) return;
        for (let i = 0; i < 150; i++) {
          scroller.scrollBy(0, -400);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        for (let i = 0; i < 60; i++) {
          scroller.scrollBy(0, 900);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      });
    });
    const scroll = judgeFrames(scrollFrames);
    add('Scrolling the transcript', 'no frame over 32 ms', scroll.text, scroll.ok);
    // Back to the bottom.
    await page.evaluate(() => {
      const scroller = document.querySelector(
        '[data-conversation][data-active="true"] [data-testid="transcript"]',
      );
      scroller?.scrollTo(0, 1e9);
    });
    await page.waitForTimeout(300);

    // Typing in the composer.
    const keystrokes = await page.evaluate(async () => {
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-conversation][data-active="true"] [data-testid="composer-input"]',
      );
      if (!input) return { handling: [], toFrame: [] };
      input.focus();
      const handling: number[] = [];
      const toFrame: number[] = [];
      // React only sees a change made through the prototype's setter (its value tracker).
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the element as `this`.
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      for (const char of 'performance budgets are tested on every change') {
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
    add(
      'Typing in the composer (work per keystroke; time to next frame)',
      '16 ms',
      `work max ${round(typingMax)} ms, median ${round(median(keystrokes.handling))} ms; next frame max ${round(Math.max(...keystrokes.toFrame))} ms`,
      typingMax <= 16,
    );

    // Opening the command palette.
    const palette = await timeToFrame(
      page,
      `${pressKey('k', 'KeyK')}
       return () => !!document.querySelector('[data-testid="palette-input"]');`,
    );
    add('Opening the command palette', '50 ms', `${round(palette)} ms`, palette <= 50);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // Opening the computer panel (its code loads on first use; measured on the second opening),
    // then resizing it.
    await timeToFrame(
      page,
      `${pressKey('j', 'KeyJ')}
       return () => !!document.querySelector('[role="tablist"][aria-label="Computer views"]');`,
    );
    await page.waitForTimeout(500);
    await page.keyboard.press('Control+j');
    await page.waitForTimeout(300);
    const panel = await timeToFrame(
      page,
      `${pressKey('j', 'KeyJ')}
       return () => { const a = document.querySelector('aside[aria-label="Computer"]'); return !!a && !a.hidden; };`,
    );
    add('Opening the computer panel', '50 ms', `${round(panel)} ms`, panel <= 50);
    const resizeFrames = await frameIntervals(page, async () => {
      const handle = page.getByRole('separator', { name: 'Resize the computer panel' });
      const box = await handle.boundingBox();
      if (!box) return;
      await page.mouse.move(box.x + box.width / 2, box.y + 200);
      await page.mouse.down();
      for (let i = 0; i < 40; i++) await page.mouse.move(box.x - i * 6, box.y + 200);
      for (let i = 0; i < 40; i++) await page.mouse.move(box.x - 240 + i * 6, box.y + 200);
      await page.mouse.up();
    });
    const resize = judgeFrames(resizeFrames);
    add('Resizing the computer panel', 'no frame over 32 ms', resize.text, resize.ok);
    await page.keyboard.press('Control+j');
    await page.waitForTimeout(300);

    // Streaming a long reply with code blocks into the 2,000-item conversation.
    const streamFrames = await frameIntervals(page, async () => {
      const view = page.locator('[data-conversation="long"][data-active="true"]');
      await view.getByTestId('composer-input').fill('stream words=2000 delay=8 chunk=2');
      await view.getByTestId('send').click();
      await expect(view.getByTestId('turn-state')).toHaveAttribute('data-state', 'completed', {
        timeout: 60_000,
      });
    });
    const stream = judgeFrames(streamFrames);
    const streamMedian = median(streamFrames.intervals);
    add(
      'Streaming a reply with code blocks',
      'no frame over 32 ms, median at display rate',
      stream.text,
      stream.ok && streamMedian <= 17.5,
    );

    // Memory over 200 bot switches.
    const cdp = await page.context().newCDPSession(page);
    const heap = async (): Promise<number> => {
      await cdp.send('HeapProfiler.collectGarbage');
      await cdp.send('HeapProfiler.collectGarbage');
      const usage = (await cdp.send('Runtime.getHeapUsage')) as { usedSize: number };
      return usage.usedSize;
    };
    const before = await heap();
    await page.evaluate(async () => {
      const bots = [...document.querySelectorAll<HTMLElement>('[data-testid="bot-item"]')];
      for (let i = 0; i < 200; i++) {
        bots[i % bots.length]?.click();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    });
    await page.waitForTimeout(500);
    const after = await heap();
    const growthMb = (after - before) / (1024 * 1024);
    add(
      'Memory after 200 bot switches',
      'under 8 MB growth',
      `${round(before / 1048576)} MB before, ${round(after / 1048576)} MB after (${growthMb >= 0 ? '+' : ''}${round(growthMb)} MB)`,
      growthMb < 8,
    );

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
