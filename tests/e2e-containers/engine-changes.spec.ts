/**
 * The engine going away and coming back while the app runs, with rootless Podman's API service
 * (started and stopped by the test on its own socket).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createBot, launch, newDataDir, pointAtEngine, removeDataDir, shot } from '../e2e/app';
import { E2E_PREFIX } from './engine';

const runtime = process.env['XDG_RUNTIME_DIR'] ?? `/run/user/${userInfo().uid}`;
const socket = path.join(runtime, `${E2E_PREFIX}podman.sock`);

function startPodman(): ChildProcess {
  return spawn('podman', ['system', 'service', '--time=0', `unix://${socket}`], {
    stdio: 'ignore',
  });
}

async function stopPodman(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await exited;
  if (existsSync(socket)) rmSync(socket, { force: true });
}

test('the app notices an engine that comes up, goes away and comes back', async () => {
  test.skip(spawnCheck() !== 0, 'Podman is not installed');
  const dataDir = newDataDir();
  let podman: ChildProcess | null = null;
  try {
    let { app, page } = await launch({ dataDir });
    await app.close();
    pointAtEngine(dataDir, `unix://${socket}`);
    ({ app, page } = await launch({ dataDir, engine: 'host' }));
    await page.getByRole('button', { name: 'Settings' }).click();
    const card = page.getByTestId('engine-card');
    await expect(card).toHaveAttribute('data-state', /missing|error/);
    await shot(page, 'c40-engine-not-running');

    // Started: the card follows by itself, without "Check again".
    podman = startPodman();
    await expect(card).toHaveAttribute('data-state', 'found', { timeout: 30_000 });
    await expect(card).toContainText('Podman');
    await expect(card.getByTestId('engine-details')).toContainText('Rootless');
    await shot(page, 'c41-engine-found-podman');

    // With a bot in an isolated computer, Kozmo watches the engine and says when it goes.
    await createBot(page, 'Pod', 'full', { kind: 'container' });
    await stopPodman(podman);
    podman = null;
    await expect(page.getByText('Podman stopped')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('The container engine stopped', { exact: true })).toBeVisible();
    await shot(page, 'c42-engine-stopped');
    podman = startPodman();
    await expect(page.getByText('Podman is back')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('The container engine stopped', { exact: true })).toHaveCount(0);
    await shot(page, 'c43-engine-back');
    await app.close();
  } finally {
    await stopPodman(podman);
    removeDataDir(dataDir);
  }
});

function spawnCheck(): number {
  try {
    return existsSync('/usr/bin/podman') || existsSync('/usr/local/bin/podman') ? 0 : 1;
  } catch {
    return 1;
  }
}
