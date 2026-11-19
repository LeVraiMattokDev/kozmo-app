import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { EngineClient } from '../../src/main/computers/engine/client';
import {
  negotiateApiVersion,
  probeCandidate,
  type Candidate,
} from '../../src/main/computers/engine/discovery';
import type { Endpoint } from '../../src/main/computers/engine/endpoint';

/**
 * Prefix of every engine object the tests create. `KOZMO_TEST_PREFIX` (which must itself start
 * with `kozmo-test-`) lets two runs share an engine without removing each other's objects.
 */
export const TEST_PREFIX = ((): string => {
  const value = process.env['KOZMO_TEST_PREFIX'] ?? 'kozmo-test-';
  if (!/^kozmo-test-[a-z0-9-]*$/.test(value))
    throw new Error(`KOZMO_TEST_PREFIX must start with kozmo-test-, not ${value}`);
  return value;
})();

export type EngineName = 'docker' | 'podman';

export function engineName(): EngineName {
  const value = process.env['KOZMO_TEST_ENGINE'] ?? 'docker';
  if (value !== 'docker' && value !== 'podman')
    throw new Error(`KOZMO_TEST_ENGINE must be docker or podman, not ${value}`);
  return value;
}

export function runtimeDir(): string {
  return process.env['XDG_RUNTIME_DIR'] ?? `/run/user/${userInfo().uid}`;
}

/** The socket the tests use: Docker's, or a Podman API service the tests start themselves. */
export function testEndpoint(): Extract<Endpoint, { kind: 'unix' }> {
  if (engineName() === 'docker') {
    const host = process.env['DOCKER_HOST'];
    if (host?.startsWith('unix://')) return { kind: 'unix', path: host.slice('unix://'.length) };
    return { kind: 'unix', path: '/var/run/docker.sock' };
  }
  return { kind: 'unix', path: path.join(runtimeDir(), 'kozmo-test-podman.sock') };
}

export function testCandidate(): Candidate {
  return {
    label: engineName() === 'docker' ? 'Docker Engine' : 'Podman',
    endpoint: testEndpoint(),
    product: null,
  };
}

export async function testClient(): Promise<EngineClient> {
  const raw = new EngineClient(testEndpoint());
  const version = await raw.version();
  const api = negotiateApiVersion(version);
  if (!api) throw new Error('Unsupported engine API');
  return raw.withVersion(api);
}

export async function engineAnswers(): Promise<boolean> {
  if (!existsSync(testEndpoint().path)) return false;
  const result = await probeCandidate(testCandidate(), 2000);
  return result.outcome === 'found';
}

/** Starts `podman system service` on the test socket; returns the process. */
export async function startPodmanService(): Promise<ChildProcess> {
  const socket = testEndpoint().path;
  const child = spawn('podman', ['system', 'service', '--time=0', `unix://${socket}`], {
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await engineAnswers()) return child;
  }
  child.kill('SIGKILL');
  throw new Error('podman system service did not come up');
}

/** Stops every Podman API service listening on the test socket (and only those). */
export function stopPodmanServices(): void {
  spawnSync('pkill', ['-f', `podman system service --time=0 unix://${testEndpoint().path}`]);
}

/**
 * Removes every container, volume and image named with the test prefix (or `prefix`, which must
 * start with it). Never touches anything else on the engine.
 */
export async function removeTestObjects(options: {
  keepTools: boolean;
  prefix?: string;
}): Promise<void> {
  const prefix = options.prefix ?? TEST_PREFIX;
  if (!prefix.startsWith(TEST_PREFIX)) throw new Error(`${prefix} is not a test prefix`);
  const client = await testClient();
  try {
    const containers = await client.json(
      { method: 'GET', path: '/containers/json', query: { all: true } },
      z.array(z.looseObject({ Id: z.string(), Names: z.array(z.string()).nullish() })),
    );
    for (const c of containers) {
      if ((c.Names ?? []).some((n) => n.replace(/^\//, '').startsWith(prefix)))
        await client.removeContainer(c.Id);
    }
    const images = await client.json(
      { method: 'GET', path: '/images/json' },
      z.array(z.looseObject({ Id: z.string(), RepoTags: z.array(z.string()).nullish() })),
    );
    for (const image of images) {
      for (const tag of image.RepoTags ?? []) {
        if (tag.replace(/^localhost\//, '').startsWith(prefix)) await client.removeImage(tag);
      }
    }
    const volumes = await client.json(
      { method: 'GET', path: '/volumes' },
      z.looseObject({ Volumes: z.array(z.looseObject({ Name: z.string() })).nullish() }),
    );
    for (const v of volumes.Volumes ?? []) {
      if (!v.Name.startsWith(prefix)) continue;
      if (options.keepTools && v.Name === `${prefix}tools`) continue;
      await client.removeVolume(v.Name);
    }
  } finally {
    client.close();
  }
}

/** Names of every test object still on the engine (should be empty after a run). */
export async function leftoverTestObjects(): Promise<string[]> {
  const client = await testClient();
  try {
    const containers = await client.json(
      { method: 'GET', path: '/containers/json', query: { all: true } },
      z.array(z.looseObject({ Names: z.array(z.string()).nullish() })),
    );
    const volumes = await client.json(
      { method: 'GET', path: '/volumes' },
      z.looseObject({ Volumes: z.array(z.looseObject({ Name: z.string() })).nullish() }),
    );
    return [
      ...containers
        .flatMap((c) => (c.Names ?? []).map((n) => n.replace(/^\//, '')))
        .filter((n) => n.startsWith(TEST_PREFIX)),
      ...(volumes.Volumes ?? []).map((v) => v.Name).filter((n) => n.startsWith(TEST_PREFIX)),
    ];
  } finally {
    client.close();
  }
}
