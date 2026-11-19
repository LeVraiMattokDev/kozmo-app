/**
 * How long a key press in a container's terminal takes to come back on screen, and how long a
 * chunk of a reply takes from leaving the agent in the container to being on screen. Reported in
 * the console and in test-results/latency.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  activeView,
  createBot,
  lastBotMessage,
  launch,
  newDataDir,
  openComputer,
  removeDataDir,
  send,
  terminalText,
  waitForTurnState,
} from '../e2e/app';
import { E2E_PREFIX } from './engine';

function summary(values: number[]): { median: number; p95: number; max: number; n: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number): number =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return {
    median: Math.round(at(0.5) * 10) / 10,
    p95: Math.round(at(0.95) * 10) / 10,
    max: Math.round((sorted.at(-1) ?? 0) * 10) / 10,
    n: sorted.length,
  };
}

test('terminal echo and streamed chunks reach the screen quickly from a container', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({
      dataDir,
      engine: 'host',
      env: { KOZMO_ENGINE_PREFIX: E2E_PREFIX },
    });
    await createBot(page, 'Lat', 'full', { kind: 'container' });
    await send(page, 'hello');
    await expect(lastBotMessage(page)).toHaveText('You said: hello', { timeout: 15 * 60_000 });
    await waitForTurnState(page, 'completed');

    // Chunks: each carries the time it left the agent; the page notes when it is on screen.
    await page.evaluate(() => {
      const seen = new Set<string>();
      const delays: number[] = [];
      (window as unknown as { __chunkDelays: number[] }).__chunkDelays = delays;
      const observer = new MutationObserver(() => {
        const now = Date.now();
        const text =
          document.querySelector('[data-conversation][data-active="true"]')?.textContent ?? '';
        for (const match of text.matchAll(/⟨t=(\d+)⟩/g)) {
          const stamp = match[1] ?? '';
          if (seen.has(stamp)) continue;
          seen.add(stamp);
          // Measured when the text is in the page; the paint follows in the same frame.
          delays.push(now - Number(stamp));
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await send(page, 'latency chunks=60 delay=80');
    await waitForTurnState(page, 'completed');
    const chunkDelays = await page.evaluate(
      () => (window as unknown as { __chunkDelays: number[] }).__chunkDelays,
    );
    expect(chunkDelays.length).toBeGreaterThan(30);

    // Terminal: time from the key event to the echoed character being drawn.
    const terminal = await openComputer(page, 'Terminal');
    const screen = terminal.getByTestId('terminal');
    await screen.click();
    await page.keyboard.type('echo ready');
    await page.keyboard.press('Enter');
    await expect.poll(() => terminalText(terminal), { timeout: 30_000 }).toContain('ready');
    await page.evaluate(() => {
      const rows = document.querySelector('[data-testid="terminal"] .xterm-rows');
      const state = { pending: null as number | null, delays: [] as number[] };
      (window as unknown as { __echo: typeof state }).__echo = state;
      document.addEventListener(
        'keydown',
        () => {
          state.pending = performance.now();
        },
        true,
      );
      if (rows)
        new MutationObserver(() => {
          if (state.pending === null) return;
          const start = state.pending;
          state.pending = null;
          // The rows change in a frame callback; wait for that frame to be presented.
          requestAnimationFrame(() => state.delays.push(performance.now() - start));
        }).observe(rows, { subtree: true, childList: true, characterData: true });
    });
    for (const char of 'abcdefghijklmnopqrstuvwxyz0123') {
      await page.keyboard.press(char);
      await page.waitForTimeout(120);
    }
    const echo = await page.evaluate(
      () => (window as unknown as { __echo: { delays: number[] } }).__echo.delays,
    );
    expect(echo.length).toBeGreaterThan(20);

    const results = {
      engine: 'Docker',
      terminalEchoMs: summary(echo),
      chunkToScreenMs: summary(chunkDelays),
    };
    console.log(JSON.stringify(results, null, 2));
    mkdirSync('test-results', { recursive: true });
    writeFileSync(path.join('test-results', 'latency.json'), JSON.stringify(results, null, 2));
    // Instant to a person: well under a tenth of a second at the median.
    expect(results.terminalEchoMs.median).toBeLessThan(100);
    expect(results.chunkToScreenMs.median).toBeLessThan(100);
    await activeView(page).getByTestId('composer-input').click();
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
