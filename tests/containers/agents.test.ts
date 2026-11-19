import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import type { Item } from '../../src/shared/model';
import { execToCompletion } from '../../src/main/computers/container/exec';
import type { TestCore } from '../unit/main/harness';
import { removeDir } from '../unit/main/harness';
import {
  botText,
  closeCore,
  createContainerBot,
  createContainerCore,
  isPodman,
  sendAndWait,
  sh,
} from './core';
import { TEST_PREFIX, testClient } from './engine';

describe(`the fake agent in a container computer (${isPodman() ? 'Podman' : 'Docker'})`, () => {
  let t: TestCore;
  let botId: string;
  let computerId: string;
  let conversationId: string;

  beforeAll(async () => {
    t = createContainerCore();
    ({ botId, computerId, conversationId } = await createContainerBot(t, {
      autonomy: 'ask',
      instructions: 'Sign every answer.',
    }));
    await t.call('computers.start', { computerId });
  });

  afterAll(async () => {
    await closeCore(t);
  });

  const items = (list: Item[], type: Item['type']): Item[] => list.filter((i) => i.type === type);

  it('streams a reply', async () => {
    const result = await sendAndWait(t, conversationId, 'stream words=300 delay=2');
    expect(result.state).toBe('completed');
    expect(botText(result.items).split(/\s+/).length).toBeGreaterThan(250);
  });

  it('records thoughts and a plan', async () => {
    const think = await sendAndWait(t, conversationId, 'think');
    expect(items(think.items, 'thought')).toHaveLength(1);
    const plan = await sendAndWait(t, conversationId, 'plan');
    expect(items(plan.items, 'plan')).toHaveLength(1);
  });

  it('runs tool calls, with terminals served inside the computer', async () => {
    const result = await sendAndWait(t, conversationId, 'tools');
    expect(result.state).toBe('completed');
    expect(items(result.items, 'tool-call').length).toBeGreaterThanOrEqual(9);
    expect(botText(result.items)).toContain('exited with 2');
    expect(botText(result.items)).toContain('hello from the terminal');
  });

  it('asks for permission with autonomy ask, and continues once allowed', async () => {
    const { turn } = await t.call('conversations.send', { conversationId, text: 'permission' });
    await t.events.waitFor(
      () =>
        t.events
          .of('turn.changed')
          .some((e) => e.turn.id === turn.id && e.turn.state === 'waiting-approval'),
      60_000,
      'approval',
    );
    const [approval] = await t.call('approvals.list', {});
    if (!approval) throw new Error('no approval');
    await t.call('approvals.respond', { approvalId: approval.id, optionId: 'allow' });
    await t.events.waitFor(
      () =>
        t.events
          .of('turn.changed')
          .some((e) => e.turn.id === turn.id && e.turn.state === 'completed'),
      60_000,
      'completed',
    );
    const { items: all } = await t.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 1000,
    });
    expect(botText(all.filter((i) => i.turnId === turn.id))).toBe('Permission granted (allow).');
  });

  it('reads and writes files inside the computer through the client', async () => {
    const result = await sendAndWait(t, conversationId, 'files name=agent-notes.txt');
    expect(botText(result.items)).toBe('Files: wrote, read "line two", outside refused.');
    expect((await sh(t, computerId, 'cat /root/agent-notes.txt')).out).toBe(
      'line one\nline two\nline three\n',
    );
  });

  it('gets the brief, the memory file and the model', async () => {
    const system = await sendAndWait(t, conversationId, 'system');
    expect(botText(system.items)).toContain('Sign every answer.');
    expect(botText(system.items)).toContain('/root/MEMORY.md');
    expect((await sh(t, computerId, 'test -f /root/MEMORY.md')).code).toBe(0);
    await t.call('bots.update', { botId, patch: { model: 'fake-large' } });
    const model = await sendAndWait(t, conversationId, 'model');
    expect(botText(model.items)).toBe('Model: fake-large');
  });

  it('takes titles and notices', async () => {
    await sendAndWait(t, conversationId, 'title to=Container');
    expect((await t.call('conversations.get', { conversationId })).title).toBe('Container');
    const notice = await sendAndWait(t, conversationId, 'notice');
    expect(items(notice.items, 'notice').length).toBeGreaterThan(0);
  });

  it('fails a turn on an agent error and on a protocol violation, then keeps working', async () => {
    expect((await sendAndWait(t, conversationId, 'error')).state).toBe('failed');
    expect((await sendAndWait(t, conversationId, 'garbage')).state).toBe('failed');
    expect(botText((await sendAndWait(t, conversationId, 'hello')).items)).toBe('You said: hello');
  });

  it('fails a turn when the agent crashes, then starts it again and resumes the session', async () => {
    const crash = await sendAndWait(t, conversationId, 'crash');
    expect(crash.state).toBe('failed');
    expect(crash.errorCode).toBe('AGENT_CRASHED');
    const remember = await sendAndWait(t, conversationId, 'remember');
    expect(botText(remember.items)).toMatch(/This session has \d+ earlier prompts\./);
    expect(botText(remember.items)).not.toBe('This session has 0 earlier prompts.');
  });

  it('cancels a slow turn, and kills an agent that hangs after the grace period', async () => {
    const { turn } = await t.call('conversations.send', {
      conversationId,
      text: 'slow seconds=60',
    });
    await t.events.waitFor(
      () =>
        t.events
          .of('turn.changed')
          .some((e) => e.turn.id === turn.id && e.turn.state === 'running'),
      60_000,
      'slow running',
    );
    await t.call('conversations.cancel', { conversationId });
    await t.events.waitFor(
      () =>
        t.events
          .of('turn.changed')
          .some((e) => e.turn.id === turn.id && e.turn.state === 'cancelled'),
      30_000,
      'slow cancelled',
    );

    const hang = await t.call('conversations.send', { conversationId, text: 'hang' });
    await t.events.waitFor(
      () =>
        t.events
          .of('turn.changed')
          .some((e) => e.turn.id === hang.turn.id && e.turn.state === 'running'),
      60_000,
      'hang running',
    );
    await new Promise((r) => setTimeout(r, 300));
    await t.call('conversations.cancel', { conversationId });
    await t.events.waitFor(
      () =>
        t.events
          .of('turn.changed')
          .some((e) => e.turn.id === hang.turn.id && e.turn.state === 'cancelled'),
      30_000,
      'hang cancelled',
    );
    // The hung agent was really killed inside the computer.
    await new Promise((r) => setTimeout(r, 2000));
    expect(
      (await sh(t, computerId, 'ps -eo args | grep "[f]ake-agent.mjs" || true')).out.trim(),
    ).toBe('');
  });

  it('ends the agent and every process Kozmo started when the app process is killed', async () => {
    const outDir = path.resolve('node_modules/.kozmo-test');
    mkdirSync(outDir, { recursive: true });
    await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        ssr: path.resolve('tests/containers/child-entry.ts'),
        outDir,
        emptyOutDir: false,
        rolldownOptions: { output: { format: 'es', entryFileNames: 'child.mjs' } },
      },
    });
    const child = spawn(process.execPath, [path.join(outDir, 'child.mjs')], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    const line = await new Promise<string>((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (c: Buffer) => {
        out += c.toString();
        const nl = out.indexOf('\n');
        if (nl >= 0) resolve(out.slice(0, nl));
      });
      child.on('exit', (code) => reject(new Error(`child exited ${code}: ${stderr}`)));
      setTimeout(() => reject(new Error(`child timed out: ${stderr}`)), 300_000);
    });
    const started = JSON.parse(line) as { computerId: string; dataDir: string };
    const client = await testClient();
    const target = {
      client,
      containerId: `${TEST_PREFIX}computer-${started.computerId}`,
      instanceId: 'observer',
      baseEnv: ['PATH=/opt/kozmo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'],
      onActivity: () => undefined,
    };
    const ps = async (): Promise<string> =>
      (
        await execToCompletion(target, {
          command: '/bin/sh',
          args: ['-c', 'ps -eo args | grep -E "fake-agent|sleep 1001" | grep -v grep || true'],
          env: {},
          cwd: '/',
        })
      ).stdout;
    expect(await ps()).toMatch(/fake-agent/);
    expect(await ps()).toMatch(/sleep 1001/);
    const pidFiles = async (): Promise<string> =>
      (
        await execToCompletion(target, {
          command: '/bin/sh',
          args: ['-c', 'ls /run/kozmo | grep -v "^observer\\." || true'],
          env: {},
          cwd: '/',
        })
      ).stdout.trim();
    expect(await pidFiles()).not.toBe('');
    child.kill('SIGKILL');
    let left = `${await ps()}${await pidFiles()}`;
    for (let i = 0; i < 60 && left.trim() !== ''; i++) {
      await new Promise((r) => setTimeout(r, 250));
      left = `${await ps()}${await pidFiles()}`;
    }
    expect(left.trim()).toBe('');
    await client.removeContainer(target.containerId);
    await client.removeVolume(`${TEST_PREFIX}home-${started.computerId}`);
    client.close();
    removeDir(started.dataDir);
  });
});

describe(`the idle stop of a container computer (${isPodman() ? 'Podman' : 'Docker'})`, () => {
  it('lets a message that arrives while the idle sweep stops the computer wait, then run', async () => {
    const logs: string[] = [];
    const t = createContainerCore({ log: (message) => logs.push(message) });
    try {
      const { computerId, conversationId } = await createContainerBot(t);
      expect((await sendAndWait(t, conversationId, 'hello')).state).toBe('completed');

      // Hold the sweep at the moment it has closed the bot's agents and is about to stop the
      // computer: the window in which a message can arrive.
      const computer = t.core.liveComputer(computerId);
      const stop = computer.stop.bind(computer);
      let reached = (): void => undefined;
      const stopping = new Promise<void>((resolve) => (reached = resolve));
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      computer.stop = async () => {
        reached();
        await gate;
        await stop();
      };
      const sweep = t.core.stopIdleComputers(Date.now() + 24 * 60 * 60_000);
      await stopping;

      const { turn } = await t.call('conversations.send', {
        conversationId,
        text: 'slow seconds=5',
      });
      const states = (): string[] =>
        t.events
          .of('turn.changed')
          .filter((e) => e.turn.id === turn.id)
          .map((e) => e.turn.state);
      // Either the turn waits for the stop (correct), or it runs on the computer being stopped.
      await vi.waitFor(
        () => {
          if (!states().includes('running') && !logs.some((l) => l.includes(turn.id)))
            throw new Error('the turn neither runs nor waits');
        },
        { timeout: 60_000, interval: 50 },
      );
      release();
      await sweep;

      await t.events.waitFor(
        () => states().some((s) => ['completed', 'failed', 'cancelled'].includes(s)),
        120_000,
        'the turn to end',
      );
      expect(states().at(-1)).toBe('completed');
      expect((await t.call('computers.get', { computerId })).state).toBe('running');
    } finally {
      await closeCore(t);
    }
  });
});
