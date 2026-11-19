import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestCore } from '../unit/main/harness';
import { removeDir } from '../unit/main/harness';
import { closeCore, createContainerBot, createContainerCore, dialogs, isPodman, sh } from './core';
import { testEndpoint } from './engine';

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

  it('never reaches the container engine or Kozmo’s own data through a shared folder', async () => {
    const socket = realpathSync(testEndpoint().path);
    const socketDir = path.dirname(socket);
    // The folder that holds the engine's socket cannot be shared at all.
    dialogs.folder = socketDir;
    await expect(
      t.call('computers.shareFolder', { computerId, name: 'sockets', readOnly: true }),
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });
    // The whole file system of this machine, shared read-only, shows neither of them.
    const around = '/';
    await share(t, computerId, 'around', around, true);
    const data = realpathSync(t.dataDir);
    await t.call('computers.start', { computerId });
    const inside = `/shared/around/${path.relative(around, socket)}`;
    const ping = await exec(`curl -sS --max-time 5 --unix-socket ${inside} http://engine/_ping`);
    expect(ping.out).not.toBe('OK');
    const dataInside = `/shared/around/${path.relative(around, data)}`;
    expect((await exec(`test -e ${dataInside}/kozmo.db`)).code).not.toBe(0);
    // The rest of the shared folder is still there.
    expect((await exec(`test -d /shared/around`)).code).toBe(0);
    await t.call('computers.unshareFolder', { computerId, name: 'around' });
    await t.call('computers.stop', { computerId });
  });

  it('takes a provider’s sign-in away from a bot that moves to another provider', async () => {
    const bot = await createContainerBot(t, { name: 'Mover', providerId: 'codex', autonomy: null });
    const run = (command: string): ReturnType<typeof sh> => sh(t, bot.computerId, command);
    await t.call('computers.start', { computerId: bot.computerId });
    // What a Codex sign-in leaves: the shared credential and the bot's link to it.
    expect(
      (
        await run(
          'echo secret-codex > /opt/kozmo-auth/codex/auth.json && mkdir -p /root/.codex && ln -sfn /opt/kozmo-auth/codex/auth.json /root/.codex/auth.json',
        )
      ).code,
    ).toBe(0);
    await t.call('bots.update', { botId: bot.botId, patch: { providerId: 'gemini' } });
    await t.call('computers.start', { computerId: bot.computerId });
    // Codex's shared credential is not reachable from a Gemini bot any more.
    expect((await run('cat /opt/kozmo-auth/codex/auth.json')).out).not.toContain('secret-codex');
    expect((await run('cat /root/.codex/auth.json')).out).not.toContain('secret-codex');
    // What a Gemini sign-in leaves: a copy of its credential in the bot's home.
    expect(
      (await run('mkdir -p /root/.gemini && echo secret-gemini > /root/.gemini/oauth_creds.json'))
        .code,
    ).toBe(0);
    await t.call('bots.update', { botId: bot.botId, patch: { providerId: 'claude' } });
    await t.call('computers.start', { computerId: bot.computerId });
    expect((await run('cat /root/.gemini/oauth_creds.json')).out).not.toContain('secret-gemini');
    await t.call('bots.delete', { botId: bot.botId, eraseFiles: true });
  });

  it('leaves no set-user or set-group program in a shared folder', async () => {
    const folder = path.join(work, 'programs');
    mkdirSync(folder);
    await share(t, computerId, 'programs', folder, false);
    await t.call('computers.start', { computerId });
    // Programs that would run as root, as another user of this machine, or with group root.
    const made = await exec(
      [
        'cd /shared/programs',
        'cp /bin/true as-root && chmod 4755 as-root',
        'cp /bin/true as-other && chown 4242:4242 as-other && chmod 6755 as-other',
        'cp /bin/true group-root && chown 4242:0 group-root && chmod 2755 group-root',
      ].join(' && '),
    );
    expect(made.code).toBe(0);
    await t.call('computers.stop', { computerId });
    await t.call('computers.unshareFolder', { computerId, name: 'programs' });
    // On a rootless engine root in the computer is the person here: such a program runs with
    // the person's own rights (or those of user ids that belong to them), so there is nothing
    // to clear.
    const engine = await t.call('computers.engine', {});
    if (engine.rootless === true) return;
    for (const name of ['as-root', 'as-other', 'group-root']) {
      expect(statSync(path.join(folder, name)).mode & 0o6000, name).toBe(0);
    }
  });

  it('keeps one Kozmo installation’s sign-ins away from another’s bots on the same engine', async () => {
    const first = await createContainerBot(t, { name: 'First', providerId: 'codex' });
    await t.call('computers.start', { computerId: first.computerId });
    expect(
      (await sh(t, first.computerId, 'echo secret-first > /opt/kozmo-auth/codex/auth.json')).code,
    ).toBe(0);
    const other = createContainerCore();
    try {
      const second = await createContainerBot(other, { name: 'Second', providerId: 'codex' });
      await other.call('computers.start', { computerId: second.computerId });
      const read = await sh(other, second.computerId, 'cat /opt/kozmo-auth/codex/auth.json');
      expect(read.out).not.toContain('secret-first');
    } finally {
      await closeCore(other);
    }
    await t.call('bots.delete', { botId: first.botId, eraseFiles: true });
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
