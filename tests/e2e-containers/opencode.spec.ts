/**
 * A real conversation with OpenCode in an isolated computer, on its free model (no account).
 * Opt-in on top of the container suite: KOZMO_TEST_REAL_OPENCODE=1. It needs the internet, and
 * the model's answers vary, so it checks what must be true rather than exact words.
 */
import { expect, test } from '@playwright/test';
import {
  activeView,
  createBot,
  launch,
  newDataDir,
  openComputer,
  removeDataDir,
  send,
  shot,
} from '../e2e/app';
import { E2E_PREFIX } from './engine';

test.skip(process.env['KOZMO_TEST_REAL_OPENCODE'] !== '1', 'Set KOZMO_TEST_REAL_OPENCODE=1');

test('OpenCode writes and runs a small program, asking first, and its files appear', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({
      dataDir,
      engine: 'host',
      env: { KOZMO_ENGINE_PREFIX: E2E_PREFIX },
    });
    await createBot(page, 'Otto', 'ask', { kind: 'container', agent: /^OpenCode/ });
    const view = activeView(page);
    // OpenCode answers without signing in, so nothing blocks the composer.
    await expect(view.getByText(/is not connected/)).toHaveCount(0);
    // And Connections does not ask for attention because of it.
    await expect(page.getByRole('button', { name: 'Connections', exact: true })).toBeVisible();
    await shot(page, 'o01-opencode-bot');
    await send(
      page,
      'Write a Python program hello.py in your home folder that prints the sum of the numbers 1 to 10. Then run it with python3 and tell me what it printed.',
    );
    const state = view.getByTestId('turn-state');
    let approvals = 0;
    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      const current = await state.getAttribute('data-state').catch(() => null);
      if (current === 'completed' || current === 'failed' || current === 'cancelled') break;
      const pending = view.locator('[data-testid="approval"][data-state="pending"]');
      if ((await pending.count()) > 0) {
        if (approvals === 0) await shot(page, 'o02-opencode-asks-first');
        approvals++;
        await pending.first().getByRole('button', { name: 'Allow once' }).click();
        await expect(pending).toHaveCount(0, { timeout: 30_000 });
        continue;
      }
      await page.waitForTimeout(500);
    }
    await expect(state).toHaveAttribute('data-state', 'completed');
    expect(approvals).toBeGreaterThan(0);
    await expect(
      view.getByTestId('tool-call').or(view.getByTestId('tool-group')).first(),
    ).toBeVisible();
    await expect(view.getByTestId('bot-message').last()).toContainText('55');
    await shot(page, 'o03-opencode-reply');
    const groups = view.getByTestId('tool-group');
    if ((await groups.count()) > 0) await groups.last().getByRole('button').first().click();
    await shot(page, 'o04-opencode-tools');
    const files = await openComputer(page, 'Files');
    await expect(files.getByRole('treeitem', { name: /hello\.py/ })).toBeVisible();
    await files.getByRole('treeitem', { name: /hello\.py/ }).click();
    await shot(page, 'o05-opencode-files');
    await openComputer(page, 'Activity');
    await shot(page, 'o06-opencode-activity');
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
