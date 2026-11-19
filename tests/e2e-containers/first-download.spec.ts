/**
 * Quitting the app during the very first download of the bots' tools, on an engine where the
 * tools volume does not exist yet, then starting it again.
 */
import { spawnSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import {
  createBot,
  lastBotMessage,
  launch,
  newDataDir,
  openComputer,
  removeDataDir,
  send,
  shot,
} from '../e2e/app';
import { E2E_PREFIX } from './engine';

/** A prefix of its own, so the tools volume is new whatever the rest of the suite kept. */
const prefix = `${E2E_PREFIX}fresh-`;
const env = { KOZMO_ENGINE_PREFIX: prefix };

function docker(args: string[]): string {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0)
    throw new Error(`docker ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** This test's containers ("name status") and volumes. */
function objects(): { containers: string[]; volumes: string[] } {
  const containers = docker(['ps', '-a', '--format', '{{.Names}} {{.State}}'])
    .split('\n')
    .filter((line) => line.startsWith(prefix));
  const volumes = docker(['volume', 'ls', '--format', '{{.Name}}'])
    .split('\n')
    .filter((name) => name.startsWith(prefix));
  return { containers, volumes };
}

function removeObjects(): void {
  for (const line of objects().containers) docker(['rm', '-f', '-v', line.split(' ')[0] ?? '']);
  for (const name of objects().volumes) docker(['volume', 'rm', '-f', name]);
}

async function progressLabel(page: Page): Promise<string> {
  return (
    (await page
      .getByTestId('progress-label')
      .textContent()
      .catch(() => null)) ?? ''
  );
}

test('quitting during the first download of the tools, then starting again, finishes the preparation', async () => {
  removeObjects();
  const dataDir = newDataDir();
  try {
    let { app, page } = await launch({ dataDir, engine: 'host', env });
    await createBot(page, 'Fresh', 'full', { kind: 'container' });
    await openComputer(page, 'Activity');
    await send(page, 'hello before quitting');
    // Quit in the middle of installing the tools: a few components in, with more to come.
    await expect
      .poll(() => progressLabel(page), { timeout: 10 * 60_000, intervals: [200] })
      .toMatch(/Installing the bots’ tools: .* \((3|4|5) of \d+\)/);
    await shot(page, 'f01-quitting-during-tools');
    await app.close();

    // The app does not leave its installer running once it has quit.
    expect(objects().containers.filter((c) => c.includes('installer'))).toEqual([]);

    ({ app, page } = await launch({ dataDir, engine: 'host', env }));
    await page.getByTestId('bot-item').first().click();
    await openComputer(page, 'Activity');
    await shot(page, 'f02-after-restart');
    await send(page, 'hello after starting again');
    // The first turn ended when the app quit, so the agent gets the conversation as context.
    await expect(lastBotMessage(page)).toContainText('hello after starting again', {
      timeout: 15 * 60_000,
    });
    await shot(page, 'f03-ready-after-restart');
    // One installer ran to the end and is gone; the computer and its home are there.
    const left = objects();
    expect(left.containers.filter((c) => c.includes('installer'))).toEqual([]);
    expect(left.volumes).toContain(`${prefix}tools`);
    await app.close();
  } finally {
    removeDataDir(dataDir);
    removeObjects();
  }
});
