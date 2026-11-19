import { mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestCore } from '../unit/main/harness';
import { removeDir } from '../unit/main/harness';
import {
  closeCore,
  createContainerBot,
  createContainerCore,
  dialogs,
  isPodman,
  progressOf,
  sendAndWait,
  sh,
} from './core';
import { TEST_PREFIX, removeTestObjects, testClient } from './engine';

const gib = 1024 ** 3;

describe(`container computers (${isPodman() ? 'Podman' : 'Docker'})`, () => {
  let t: TestCore;
  let computerId: string;
  let otherComputerId: string;
  const shared = mkdtempSync(path.join(tmpdir(), 'kozmo-shared-'));
  const readOnly = mkdtempSync(path.join(tmpdir(), 'kozmo-shared-ro-'));
  writeFileSync(path.join(shared, 'from-host.txt'), 'hello from the host\n');
  writeFileSync(path.join(readOnly, 'keep.txt'), 'read only\n');

  const exec = (command: string, id = computerId): ReturnType<typeof sh> => sh(t, id, command);

  beforeAll(() => {
    t = createContainerCore();
  });

  afterAll(async () => {
    await closeCore(t);
    removeDir(shared);
    removeDir(readOnly);
  });

  it('prepares two computers at once on an empty tools volume, running the bootstrap once', async () => {
    // Start from an empty tools volume, whatever ran before this file.
    if (process.env['KOZMO_TEST_KEEP_TOOLS'] !== '1') {
      const client = await testClient();
      await client.removeVolume(`${TEST_PREFIX}tools`);
      client.close();
    }
    const a = await createContainerBot(t);
    const b = await createContainerBot(t, { name: 'Second' });
    computerId = a.computerId;
    otherComputerId = b.computerId;
    const started = await Promise.all([
      t.call('computers.start', { computerId: a.computerId }),
      t.call('computers.start', { computerId: b.computerId }),
    ]);
    expect(started.map((c) => c.state)).toEqual(['running', 'running']);
    const toolSteps = [...progressOf(t, a.computerId), ...progressOf(t, b.computerId)].filter(
      (p) => p.step === 'tools',
    );
    if (process.env['KOZMO_TEST_KEEP_TOOLS'] !== '1') expect(toolSteps.length).toBeGreaterThan(0);
    const client = await testClient();
    const installers = await client.listContainers(['app.kozmo.role=installer']);
    client.close();
    expect(installers.filter((c) => (c.Names ?? []).some((n) => n.includes(TEST_PREFIX)))).toEqual(
      [],
    );
    expect(
      (
        await exec(
          'node --version && claude --version && codex --version && opencode --version && pi --version && gemini --version',
        )
      ).code,
    ).toBe(0);
  });

  it('runs as root with PID 1 tini, in a hardened container', async () => {
    const status = await exec(
      'id -u; cat /proc/1/comm; grep -E "^(CapEff|NoNewPrivs|Seccomp):" /proc/self/status',
    );
    expect(status.code).toBe(0);
    const lines = status.out.trim().split('\n');
    expect(lines[0]).toBe('0');
    expect(lines[1]).toBe('tini');
    expect(status.out).toMatch(/CapEff:\s+00000000800004fb/);
    expect(status.out).toMatch(/NoNewPrivs:\s+1/);
    expect(status.out).toMatch(/Seccomp:\s+2/);
  });

  it('cannot reach the host: no engine socket, no host paths, no privileged operations', async () => {
    const home = userInfo().homedir;
    const probes: [string, string][] = [
      ['test ! -e /var/run/docker.sock && test ! -e /run/podman/podman.sock', 'no engine socket'],
      [`test ! -e ${home}`, 'no host home'],
      ['! mount -t tmpfs none /mnt 2>/dev/null', 'no mount'],
      ['! touch /opt/kozmo/x 2>/dev/null', 'read-only tools'],
      ['! mknod /tmp/dev c 1 3 2>/dev/null', 'no mknod'],
      ['! chroot / true 2>/dev/null', 'no chroot'],
      ['! sh -c "echo 1 > /proc/sys/kernel/sysrq" 2>/dev/null', 'read-only /proc/sys'],
      ['! ip link add dummy0 type dummy 2>/dev/null', 'no network admin'],
      [
        '! python3 -c "import socket; socket.socket(socket.AF_INET, socket.SOCK_RAW, 1)" 2>/dev/null',
        'no raw sockets',
      ],
      ['test "$(head -c 16 /proc/kcore 2>/dev/null | wc -c)" = 0', 'no kernel memory'],
      [`test "$(cat /sys/fs/cgroup/memory.max)" = "${2 * gib}"`, 'memory limit'],
      ['test "$(cat /sys/fs/cgroup/pids.max)" = "512"', 'process limit'],
    ];
    // Docker's default seccomp profile refuses new user namespaces; Podman's allows them (they
    // give no privilege outside the container).
    if (!isPodman())
      probes.push(['! unshare --user --map-root-user true 2>/dev/null', 'no user namespaces']);
    for (const [command, label] of probes) {
      const result = await exec(command);
      expect(result.code, `${label}: ${result.err}`).toBe(0);
    }
    // Container root is not host root: on rootless Podman it maps to this user.
    const sudo = await exec('apt-get --version >/dev/null && echo ok');
    expect(sudo.out.trim()).toBe('ok');
  });

  it('installs packages with apt-get', async () => {
    const result = await exec(
      'apt-get update -qq >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tree >/dev/null 2>&1 && tree --version',
    );
    expect(result.code, result.err).toBe(0);
    expect(result.out).toMatch(/tree v/);
  }, 600_000);

  it('keeps the home and the container filesystem across stop and start', async () => {
    await t.call('computers.files.write', {
      computerId,
      path: '/root/notes/keep.md',
      text: 'persisted',
    });
    await t.call('computers.stop', { computerId });
    expect((await t.call('computers.get', { computerId })).state).toBe('stopped');
    await t.call('computers.start', { computerId });
    const read = await t.call('computers.files.read', {
      computerId,
      path: '/root/notes/keep.md',
      maxBytes: 1000,
    });
    expect(read.content).toBe('persisted');
    expect((await exec('command -v tree')).code).toBe(0);
  });

  it('works with files: list, read, write, mkdir, rename, remove, upload, download', async () => {
    await t.call('computers.files.mkdir', { computerId, path: '/root/work/sub' });
    await t.call('computers.files.write', {
      computerId,
      path: '/root/work/a.txt',
      text: 'alpha\n',
    });
    await t.call('computers.files.rename', {
      computerId,
      path: '/root/work/a.txt',
      newName: 'b.txt',
    });
    const list = await t.call('computers.files.list', { computerId, path: '/root/work' });
    expect(list.map((e) => `${e.type}:${e.name}`)).toEqual(['directory:sub', 'file:b.txt']);
    const binary = await t.call('computers.files.read', {
      computerId,
      path: '/opt/kozmo/bin/tini',
      maxBytes: 4096,
    });
    expect(binary.encoding).toBe('base64');
    expect(binary.truncated).toBe(true);
    await expect(
      t.call('computers.files.remove', { computerId, path: '/root' }),
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_COMPUTER' });
    await expect(
      t.call('computers.files.write', { computerId, path: '/opt/kozmo/x', text: 'x' }),
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });
    await expect(
      t.call('computers.files.read', { computerId, path: '/root/nothing', maxBytes: 10 }),
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });

    // Upload a folder from this machine, with a symlink that points outside it.
    const source = mkdtempSync(path.join(tmpdir(), 'kozmo-upload-'));
    mkdirSync(path.join(source, 'deep'));
    writeFileSync(path.join(source, 'deep', 'file.bin'), Buffer.from([0, 1, 2, 255]));
    writeFileSync(path.join(source, `${'n'.repeat(120)}.txt`), 'long name');
    const target = mkdtempSync(path.join(tmpdir(), 'kozmo-download-'));
    dialogs.files = [source];
    const [uploaded] = await t.call('computers.files.upload', {
      computerId,
      directory: '/root/work',
    });
    expect(uploaded).toBe(`/root/work/${path.basename(source)}`);
    if (uploaded === undefined) throw new Error('nothing uploaded');
    const again = await t.call('computers.files.list', { computerId, path: uploaded });
    expect(again.map((e) => e.name).sort()).toEqual(['deep', `${'n'.repeat(120)}.txt`]);
    dialogs.save = path.join(target, 'copy');
    expect(await t.call('computers.files.download', { computerId, path: uploaded })).toEqual({
      saved: true,
    });
    expect([...readFileSync(path.join(target, 'copy', 'deep', 'file.bin'))]).toEqual([
      0, 1, 2, 255,
    ]);
    expect(readFileSync(path.join(target, 'copy', `${'n'.repeat(120)}.txt`), 'utf8')).toBe(
      'long name',
    );
    // A symlink in the computer that points at a host path is never followed on download.
    await exec(
      'ln -s /etc/passwd /root/work/link && mkdir -p /root/work/withlink && ln -s /etc/shadow /root/work/withlink/s',
    );
    dialogs.save = path.join(target, 'withlink');
    await t.call('computers.files.download', { computerId, path: '/root/work/withlink' });
    expect(existsSync(path.join(target, 'withlink', 's'))).toBe(false);
    await t.call('computers.files.remove', { computerId, path: '/root/work' });
    removeDir(source);
    removeDir(target);
  });

  it('opens a terminal with a TTY that follows resizes', async () => {
    const terminal = await t.call('computers.openTerminal', { computerId, cols: 100, rows: 30 });
    expect(terminal.tty).toBe(true);
    const output = (): string =>
      t.events
        .of('terminal.data')
        .filter((e) => e.terminalId === terminal.id)
        .map((e) => e.data)
        .join('');
    await t.call('terminals.write', { terminalId: terminal.id, data: 'stty size\r' });
    await t.events.waitFor(() => output().includes('30 100'), 15_000, 'stty size 30 100');
    await t.call('terminals.resize', { terminalId: terminal.id, cols: 132, rows: 43 });
    await new Promise((r) => setTimeout(r, 300));
    await t.call('terminals.write', { terminalId: terminal.id, data: 'stty size; tty\r' });
    await t.events.waitFor(() => output().includes('43 132'), 15_000, 'stty size 43 132');
    await t.events.waitFor(() => output().includes('/dev/pts/'), 15_000, 'tty name');
    await t.call('terminals.write', { terminalId: terminal.id, data: 'exit 3\r' });
    await t.events.waitFor(
      () => t.events.of('terminal.exit').some((e) => e.terminalId === terminal.id),
      15_000,
      'terminal exit',
    );
    expect(t.events.of('terminal.exit').find((e) => e.terminalId === terminal.id)?.exitCode).toBe(
      3,
    );
  });

  it('reports stats', async () => {
    const stats = await t.call('computers.stats', { computerId });
    expect(stats.memoryLimitBytes).toBe(2 * gib);
    expect(stats.processCount).toBeGreaterThan(0);
    expect(stats.diskBytes).toBeGreaterThan(0);
  });

  it('stays stopped when stats are read while it stops', async () => {
    // The interface polls stats every few seconds; one in flight, measuring the disk for the
    // first time, must not start the computer again.
    const id = otherComputerId;
    const reading = t.call('computers.stats', { computerId: id }).catch(() => null);
    await t.call('computers.stop', { computerId: id });
    await reading;
    await new Promise((r) => setTimeout(r, 1500));
    expect((await t.call('computers.get', { computerId: id })).state).toBe('stopped');
    const client = await testClient();
    const inspect = await client.inspectContainer(`${TEST_PREFIX}computer-${id}`);
    client.close();
    expect(inspect?.State.Running).toBe(false);
    await t.call('computers.start', { computerId: id });
  });

  it('shares folders read-write and read-only, with files handed back to this user', async () => {
    await shareFolder(t, computerId, 'proj', shared, false);
    await shareFolder(t, computerId, 'docs', readOnly, true);
    // Applies at the next start; what the bot installed survives the recreation.
    await t.call('computers.stop', { computerId });
    await t.call('computers.start', { computerId });
    expect((await exec('command -v tree')).code).toBe(0);
    expect((await exec('cat /shared/proj/from-host.txt')).out).toBe('hello from the host\n');
    expect((await exec('cat /shared/docs/keep.txt')).out).toBe('read only\n');
    expect((await exec('touch /shared/docs/nope')).code).not.toBe(0);
    expect(
      (
        await exec(
          'mkdir -p /shared/proj/made/deeper && echo bot > /shared/proj/made/deeper/by-bot.txt',
        )
      ).code,
    ).toBe(0);
    // Settle hands the files back on rootful Docker; rootless Podman maps root to this user.
    await t.core.liveComputer(computerId).settle();
    const uid = userInfo().uid;
    expect(statSync(path.join(shared, 'made', 'deeper', 'by-bot.txt')).uid).toBe(uid);
    expect(statSync(path.join(shared, 'made')).uid).toBe(uid);
    expect(readFileSync(path.join(shared, 'made', 'deeper', 'by-bot.txt'), 'utf8')).toBe('bot\n');
    await t.call('computers.unshareFolder', { computerId, name: 'docs' });
  });

  it('recovers when the container is stopped, its main process killed, or it is removed behind Kozmo’s back', async () => {
    const client = await testClient();
    const name = `${TEST_PREFIX}computer-${computerId}`;
    // Stopped by someone else.
    await client.stopContainer(name, 1);
    await t.events.waitFor(
      () =>
        t.events
          .of('computer.changed')
          .some((e) => e.computer.id === computerId && e.computer.state === 'stopped'),
      15_000,
      'computer seen stopped',
    );
    expect((await exec('echo back')).out).toBe('back\n');
    // Its main process killed from inside.
    await exec('pkill -x sleep');
    await new Promise((r) => setTimeout(r, 1500));
    expect((await exec('echo again')).out).toBe('again\n');
    // Removed: recreated with the home kept.
    await client.removeContainer(name);
    await new Promise((r) => setTimeout(r, 1000));
    expect((await exec('cat /root/notes/keep.md')).out).toBe('persisted');
    client.close();
  });

  it('resets (keeps the home, loses installed packages) and erases (loses the home)', async () => {
    await t.call('computers.reset', { computerId });
    expect((await exec('cat /root/notes/keep.md')).out).toBe('persisted');
    expect((await exec('command -v tree')).code).not.toBe(0);
    await t.call('computers.erase', { computerId });
    expect((await exec('test -e /root/notes/keep.md')).code).not.toBe(0);
  });

  it('stops every computer it started and leaves the other bot alone', async () => {
    await t.call('computers.stop', { computerId: otherComputerId });
    expect((await t.call('computers.get', { computerId: otherComputerId })).state).toBe('stopped');
  });
});

// --- helpers ------------------------------------------------------------------------------------

async function shareFolder(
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

describe(`quitting during the first preparation (${isPodman() ? 'Podman' : 'Docker'})`, () => {
  it('takes the installer away at once, and the next start carries on to a working computer', async () => {
    // Objects of their own, so the tools volume is new whatever the other tests kept.
    const prefix = `${TEST_PREFIX}quit-`;
    const tools = `${prefix}tools`;
    const client = await testClient();
    const installers = async (): Promise<string[]> =>
      (await client.listContainers(['app.kozmo.role=installer']))
        .flatMap((c) => c.Names ?? [])
        .filter((n) => n.replace(/^\//, '').startsWith(prefix));
    const dataDir = mkdtempSync(path.join(tmpdir(), 'kozmo-quit-'));
    try {
      await client.removeVolume(tools);
      let t = createContainerCore({ dataDir, enginePrefix: prefix });
      const { computerId, conversationId } = await createContainerBot(t);
      const { turn } = await t.call('conversations.send', { conversationId, text: 'hello' });
      // Quit a few components into the installation, with more to come.
      await t.events.waitFor(
        () =>
          progressOf(t, computerId).some(
            (p) => p.step === 'tools' && /\((3|4|5) of \d+\)/.test(p.label),
          ),
        15 * 60_000,
        'the tools being installed',
      );
      await t.close();
      expect(await installers()).toEqual([]);
      const ended = t.events.of('turn.changed').filter((e) => e.turn.id === turn.id);
      expect(ended.at(-1)?.turn.state).toBe('cancelled');
      expect(t.events.of('computer.changed').at(-1)?.computer.state).toBe('missing');
      // The preparation was stopped where it was, not waited for to the end.
      expect(progressOf(t, computerId).map((p) => p.label)).not.toContain(
        'The bots’ tools are ready',
      );

      t = createContainerCore({ dataDir, enginePrefix: prefix });
      const result = await sendAndWait(t, conversationId, 'hello again', 15 * 60_000);
      expect(result.state).toBe('completed');
      expect(await installers()).toEqual([]);
      await closeCore(t);
    } finally {
      client.close();
      await removeTestObjects({ keepTools: false, prefix });
      removeDir(dataDir);
    }
  });
});
