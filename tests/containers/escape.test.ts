import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestCore } from '../unit/main/harness';
import { removeDir } from '../unit/main/harness';
import { closeCore, createContainerBot, createContainerCore, dialogs, isPodman, sh } from './core';

/**
 * A hostile bot (root in its computer) tries to reach this machine beyond the folders the person
 * shared with it.
 */
describe(`a hostile bot stays in its computer (${isPodman() ? 'Podman' : 'Docker'})`, () => {
  let t: TestCore;
  let computerId: string;
  const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'kozmo-escape-')));

  const exec = (command: string): ReturnType<typeof sh> => sh(t, computerId, command);

  beforeAll(async () => {
    t = createContainerCore();
    ({ computerId } = await createContainerBot(t));
  });

  afterAll(async () => {
    await closeCore(t);
    // Files the bot made may belong to root on this machine; the container removes them.
    removeDir(work);
  });

  it('cannot turn a shared folder into a link to another folder of this machine', async () => {
    const outer = path.join(work, 'outer');
    const inner = path.join(outer, 'inner');
    mkdirSync(inner, { recursive: true });
    await share(t, computerId, 'outer', outer, false);
    await share(t, computerId, 'inner', inner, true);
    await t.call('computers.start', { computerId });
    // Through the read-write share, replace the other shared folder with a link to `/`.
    expect((await exec('rm -rf /shared/outer/inner && ln -s / /shared/outer/inner')).code).toBe(0);
    await t.call('computers.stop', { computerId });
    // The next start must not mount this machine's root folder in the computer.
    const started = await t.call('computers.start', { computerId }).then(
      () => 'started',
      (error: unknown) => (error as { code?: string }).code ?? 'failed',
    );
    if (started === 'started') {
      expect((await exec(`test -e /shared/inner${work}`)).code).not.toBe(0);
    } else {
      expect(started).toBe('COMPUTER_UNAVAILABLE');
    }
    // Clean up through this machine: the link is the person's to remove.
    rmSync(inner, { force: true });
    mkdirSync(inner);
    await t.call('computers.unshareFolder', { computerId, name: 'inner' });
    await t.call('computers.unshareFolder', { computerId, name: 'outer' });
    await t.call('computers.stop', { computerId });
  });
});

async function share(
  t: TestCore,
  computerId: string,
  name: string,
  hostPath: string,
  readOnly: boolean,
): Promise<void> {
  dialogs.folder = hostPath;
  const computer = await t.call('computers.shareFolder', { computerId, name, readOnly });
  expect(computer?.sharedFolders.some((f) => f.name === name)).toBe(true);
}
