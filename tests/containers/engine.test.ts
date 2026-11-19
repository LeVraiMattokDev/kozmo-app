/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- asymmetric matchers are typed any */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FrameDecoder } from '../../src/main/computers/engine/mux';
import { discoverEngine } from '../../src/main/computers/engine/discovery';
import { hostEnvironment } from '../../src/main/computers/engine/service';
import { execToCompletion } from '../../src/main/computers/container/exec';
import type { TestCore } from '../unit/main/harness';
import { closeCore, createContainerBot, createContainerCore, isPodman, sh } from './core';
import {
  TEST_PREFIX,
  startPodmanService,
  stopPodmanServices,
  testClient,
  testEndpoint,
} from './engine';

describe(`the engine (${isPodman() ? 'Podman' : 'Docker'})`, () => {
  it('is found and identified at its socket', async () => {
    const result = await discoverEngine(hostEnvironment(), `unix://${testEndpoint().path}`);
    expect(result.engine).not.toBeNull();
    expect(result.engine?.kind).toBe(isPodman() ? 'podman' : 'docker');
    expect(result.engine?.name).toBe(isPodman() ? 'Podman' : 'Docker Engine');
    expect(result.engine?.rootless).toBe(isPodman());
    expect(result.engine?.apiVersion).toMatch(/^1\.\d+$/);
  });

  it('reports an explicit address with nothing behind it, without trying anything else', async () => {
    const result = await discoverEngine(hostEnvironment(), 'unix:///nonexistent/kozmo-test.sock');
    expect(result.engine).toBeNull();
    expect(result.results.map((r) => r.outcome)).toEqual(['absent']);
  });

  it('separates stdout and stderr of a real exec', async () => {
    const client = await testClient();
    const t = createContainerCore();
    try {
      const { computerId } = await createContainerBot(t);
      await t.call('computers.start', { computerId });
      const target = {
        client,
        containerId: `${TEST_PREFIX}computer-${computerId}`,
        instanceId: 'mux',
        baseEnv: [],
        onActivity: () => undefined,
      };
      const result = await execToCompletion(target, {
        command: '/bin/sh',
        args: ['-c', 'printf out; printf err >&2; head -c 300000 /dev/zero | tr "\\0" x; exit 7'],
        env: {},
        cwd: '/',
      });
      expect(result.exitCode).toBe(7);
      expect(result.stderr).toBe('err');
      expect(result.stdout.startsWith('out')).toBe(true);
      expect(result.stdout.length).toBe(300_003);
      expect(new FrameDecoder().push(Buffer.alloc(0))).toEqual([]);
    } finally {
      client.close();
      await closeCore(t);
    }
  });
});

describe.runIf(isPodman())('when the Podman API service restarts', () => {
  let t: TestCore;
  beforeAll(() => {
    t = createContainerCore();
  });
  afterAll(async () => {
    await closeCore(t);
  });

  it('reports the engine gone, and the running computer works again once it is back', async () => {
    const { computerId } = await createContainerBot(t);
    await t.call('computers.start', { computerId });
    await sh(t, computerId, 'echo before > /root/before.txt');
    stopPodmanServices();
    await new Promise((r) => setTimeout(r, 500));
    await expect(
      t.call('computers.files.list', { computerId, path: '/root' }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/ENGINE_MISSING|COMPUTER_UNAVAILABLE/) as unknown as string,
    });
    await t.events.waitFor(
      () => t.events.of('engine.changed').some((e) => e.status.state === 'missing'),
      30_000,
      'engine missing',
    );
    await startPodmanService();
    await t.call('computers.engine', {});
    await t.events.waitFor(
      () => t.events.of('engine.changed').filter((e) => e.status.state === 'found').length > 0,
      30_000,
      'engine back',
    );
    // Containers keep running while Podman's API service is away.
    expect((await sh(t, computerId, 'cat /root/before.txt')).out).toBe('before\n');
  });
});
