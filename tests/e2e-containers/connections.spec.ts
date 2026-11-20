/**
 * Connections with a real engine: each provider's own sign-in runs in a short-lived container
 * and is followed as far as possible without an account, then cancelled. No real credential is
 * used and no sign-in is completed.
 */
import { spawnSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { activeView, createBot, launch, newDataDir, removeDataDir, shot } from '../e2e/app';
import { E2E_PREFIX } from './engine';

const env = { KOZMO_ENGINE_PREFIX: E2E_PREFIX };

function signInContainers(): string[] {
  const out = spawnSync('docker', ['ps', '-a', '--format', '{{.Names}}'], { encoding: 'utf8' });
  return out.stdout.split('\n').filter((n) => n.startsWith(`${E2E_PREFIX}signin`));
}

async function openSignIn(page: Page, provider: string): Promise<void> {
  const card = page.getByRole('listitem', { name: provider });
  await card
    .locator('[data-method="subscription"]')
    .getByRole('button', { name: 'Sign in' })
    .click();
  await expect(page.getByRole('dialog', { name: `Sign in to ${provider}` })).toBeVisible();
}

test('each provider’s subscription sign-in shows its link or its question, and cancelling leaves nothing', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir, engine: 'host', env });
    await page.getByRole('button', { name: 'Connections' }).click();
    const steps: { provider: string; expect: 'link' | 'link+code' | 'question' }[] = [
      { provider: 'Claude Code', expect: 'link' },
      { provider: 'Codex', expect: 'link+code' },
      { provider: 'Gemini CLI', expect: 'link' },
      { provider: 'OpenCode', expect: 'question' },
      { provider: 'Pi', expect: 'question' },
    ];
    // Opening a link is recorded instead of starting a browser.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as Record<string, unknown>)['kozmoOpened'] = opened;
      shell.openExternal = (url: string) => {
        opened.push(url);
        return Promise.resolve();
      };
    });
    const clipboardText = (): Promise<string> =>
      app.evaluate(({ clipboard }) => clipboard.readText());
    for (const step of steps) {
      await openSignIn(page, step.provider);
      const dialog = page.getByRole('dialog', { name: `Sign in to ${step.provider}` });
      const aside = dialog.getByTestId('sign-in-steps');
      if (step.expect === 'question') {
        // Its program asks something first (which account) in the terminal.
        await expect(dialog.locator('.xterm-rows')).toContainText(/\S/, { timeout: 240_000 });
        await page.waitForTimeout(4000);
        // Links it shows before signing in (terms, documentation) are not offered as the page.
        await expect(aside.getByTestId('sign-in-link')).toHaveCount(0);
        // Ctrl+V pastes into the terminal.
        await app.evaluate(({ clipboard }) => clipboard.writeText('kozmo-pasted'));
        await dialog.locator('.xterm').click();
        await page.keyboard.press('Control+V');
      } else {
        await expect(aside.getByTestId('sign-in-link')).toBeVisible({ timeout: 240_000 });
        // The copied link is the whole link, however long, and the one the button opens.
        await app.evaluate(({ clipboard }) => clipboard.writeText(''));
        await aside.getByRole('button', { name: 'Copy the link' }).click();
        await expect.poll(clipboardText).toMatch(/^https:\/\/\S+$/);
        const link = await clipboardText();
        if (step.provider === 'Claude Code') {
          expect(link).toContain('code_challenge=');
          expect(link).toContain('state=');
        }
        if (step.provider === 'Gemini CLI') expect(link).toContain('client_id=');
        await aside.getByRole('button', { name: /^Open / }).click();
        await expect
          .poll(() =>
            app.evaluate(() =>
              ((globalThis as Record<string, unknown>)['kozmoOpened'] as string[]).at(-1),
            ),
          )
          .toBe(link);
        if (step.expect === 'link+code') {
          await expect(aside.getByTestId('sign-in-code')).toContainText(
            /[A-Z0-9]{4}-[A-Z0-9]{4,6}/,
          );
          await aside.getByRole('button', { name: 'Copy the code' }).click();
          await expect.poll(clipboardText).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4,6}$/);
        }
      }
      await shot(
        page,
        `c2${steps.indexOf(step)}-sign-in-${step.provider.split(' ')[0]?.toLowerCase()}`,
      );
      if (step.provider === 'Claude Code') {
        // A code Claude refuses ends the sign-in with Claude's own explanation, and a way to
        // start again.
        await aside.getByTestId('sign-in-code-input').fill('not-a-real-code#state');
        await aside.getByRole('button', { name: 'Connect' }).click();
        await expect(dialog.getByText('The sign-in did not finish')).toBeVisible({
          timeout: 60_000,
        });
        await expect(dialog).toContainText(/code wasn.t accepted/i);
        await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible();
        await shot(page, 'c25-sign-in-refused');
        await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
      } else {
        await dialog.getByRole('button', { name: 'Cancel' }).click();
      }
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => signInContainers(), { timeout: 30_000 }).toEqual([]);
    }
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});

test('a bot in an isolated computer whose provider is not connected says what to do', async () => {
  const dataDir = newDataDir();
  try {
    const { app, page } = await launch({ dataDir, engine: 'host', env });
    await createBot(page, 'Cleo', 'full', { kind: 'container', agent: /^Claude Code/ });
    const view = activeView(page);
    await expect(view.getByText('Claude Code is not connected')).toBeVisible();
    await expect(view.getByTestId('send')).toBeDisabled();
    await shot(page, 'c30-not-connected');
    await view.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByRole('listitem', { name: 'Claude Code' })).toBeVisible();
    // Delete the bot (its computer was never made).
    await page.getByTestId('bot-item').first().click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Edit Cleo' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit Cleo' });
    await editor.getByRole('tab', { name: 'Archive or delete' }).click();
    await editor.getByRole('button', { name: 'Delete…' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByRole('textbox').fill('Cleo');
    await confirm.getByRole('button', { name: 'Delete Cleo' }).click();
    await expect(page.getByTestId('bot-item')).toHaveCount(0);
    await app.close();
  } finally {
    removeDataDir(dataDir);
  }
});
