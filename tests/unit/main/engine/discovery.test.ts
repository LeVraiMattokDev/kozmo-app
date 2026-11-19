/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- asymmetric matchers are typed any */
import { chmodSync, mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  discoverEngine,
  dockerContextEndpoint,
  engineCandidates,
  identifyEngine,
  negotiateApiVersion,
  probeCandidate,
  type Candidate,
  type DiscoveryEnvironment,
  type ProbeResult,
} from '../../../../src/main/computers/engine/discovery';
import { describeEndpoint, parseEndpoint } from '../../../../src/main/computers/engine/endpoint';
import { EngineService } from '../../../../src/main/computers/engine/service';
import { removeDir } from '../harness';

function environment(
  overrides: Partial<DiscoveryEnvironment> = {},
  files: Record<string, string> = {},
): DiscoveryEnvironment {
  return {
    platform: 'linux',
    env: { XDG_RUNTIME_DIR: '/run/user/1000' },
    homedir: '/home/ada',
    readFile: (file) => files[file] ?? null,
    exists: () => true,
    ...overrides,
  };
}

describe('engine endpoints', () => {
  it('parses the forms people and tools write', () => {
    expect(parseEndpoint('unix:///var/run/docker.sock')).toEqual({
      ok: true,
      endpoint: { kind: 'unix', path: '/var/run/docker.sock' },
    });
    expect(parseEndpoint('/run/podman/podman.sock')).toEqual({
      ok: true,
      endpoint: { kind: 'unix', path: '/run/podman/podman.sock' },
    });
    expect(parseEndpoint('npipe:////./pipe/docker_engine')).toEqual({
      ok: true,
      endpoint: { kind: 'npipe', path: '\\\\.\\pipe\\docker_engine' },
    });
    expect(parseEndpoint('npipe:///./pipe/podman-machine-default')).toEqual({
      ok: true,
      endpoint: { kind: 'npipe', path: '\\\\.\\pipe\\podman-machine-default' },
    });
    expect(parseEndpoint('\\\\.\\pipe\\docker_engine')).toMatchObject({ ok: true });
    expect(parseEndpoint('tcp://127.0.0.1:2375')).toEqual({
      ok: true,
      endpoint: { kind: 'tcp', host: '127.0.0.1', port: 2375 },
    });
    expect(parseEndpoint('tcp://192.168.1.2:2375')).toMatchObject({ ok: false });
    expect(parseEndpoint('ssh://me@host')).toMatchObject({ ok: false });
    expect(parseEndpoint('unix://relative')).toMatchObject({ ok: false });
    expect(describeEndpoint({ kind: 'npipe', path: '\\\\.\\pipe\\docker_engine' })).toBe(
      'npipe:////./pipe/docker_engine',
    );
  });
});

describe('engine discovery', () => {
  it('looks in the documented order on each platform', () => {
    const linux = engineCandidates(
      environment({
        env: { XDG_RUNTIME_DIR: '/run/user/1000', DOCKER_HOST: 'unix:///custom.sock' },
      }),
      'unix:///mine.sock',
    );
    expect(linux.candidates.map((c) => `${c.label} ${describeEndpoint(c.endpoint)}`)).toEqual([
      'Your setting unix:///mine.sock',
      'DOCKER_HOST unix:///custom.sock',
      'Docker Engine unix:///var/run/docker.sock',
      'Docker Engine (rootless) unix:///run/user/1000/docker.sock',
      'Podman unix:///run/user/1000/podman/podman.sock',
      'Podman (system) unix:///run/podman/podman.sock',
      'Docker Desktop unix:///home/ada/.docker/desktop/docker.sock',
      'Rancher Desktop unix:///home/ada/.rd/docker.sock',
      'Colima unix:///home/ada/.colima/default/docker.sock',
      'Colima unix:///home/ada/.colima/docker.sock',
    ]);
    const mac = engineCandidates(
      environment({ platform: 'darwin', env: { TMPDIR: '/var/folders/x' }, homedir: '/Users/ada' }),
      null,
    );
    expect(mac.candidates.map((c) => c.label)).toEqual([
      'Docker Desktop',
      'OrbStack',
      'Colima',
      'Colima',
      'Rancher Desktop',
      'Podman machine',
      'Podman machine',
      'Docker',
    ]);
    const windows = engineCandidates(
      environment({ platform: 'win32', env: {}, homedir: 'C:\\Users\\ada' }),
      null,
    );
    expect(windows.candidates.map((c) => describeEndpoint(c.endpoint))).toEqual([
      'npipe:////./pipe/docker_engine',
      'npipe:////./pipe/podman-machine-default',
    ]);
  });

  it('follows the Docker CLI’s current context', () => {
    const digest = createHash('sha256').update('desktop-linux').digest('hex');
    const files = {
      '/home/ada/.docker/config.json': JSON.stringify({ currentContext: 'desktop-linux' }),
      [`/home/ada/.docker/contexts/meta/${digest}/meta.json`]: JSON.stringify({
        Endpoints: { docker: { Host: 'unix:///home/ada/.docker/desktop/docker.sock' } },
      }),
    };
    expect(dockerContextEndpoint(environment({}, files))).toEqual({
      name: 'desktop-linux',
      host: 'unix:///home/ada/.docker/desktop/docker.sock',
    });
    const { candidates } = engineCandidates(environment({}, files), null);
    expect(candidates[0]).toMatchObject({
      label: 'Docker context "desktop-linux"',
      product: 'Docker Desktop',
    });
  });

  it('skips missing sockets, reports refused ones, and stops at the first engine', async () => {
    const probed: string[] = [];
    const probe = (candidate: Candidate): Promise<ProbeResult> => {
      probed.push(candidate.label);
      if (candidate.label === 'Docker Engine')
        return Promise.resolve({ candidate, outcome: 'denied', detail: 'EACCES', engine: null });
      return Promise.resolve({
        candidate,
        outcome: 'found',
        detail: '',
        engine: identifyEngine(
          candidate,
          { Version: '5.4.2', ApiVersion: '1.41', Components: [{ Name: 'Podman Engine' }] },
          null,
          '1.41',
        ),
      });
    };
    const env = environment({
      exists: (file) => file === '/var/run/docker.sock' || file.endsWith('podman.sock'),
    });
    const result = await discoverEngine(env, null, probe);
    expect(probed).toEqual(['Docker Engine', 'Podman']);
    expect(result.engine?.name).toBe('Podman');
    expect(result.results.map((r) => r.outcome)).toEqual(['denied', 'absent', 'found']);
  });

  it('never replaces the person’s own setting with something else', async () => {
    const probe = (candidate: Candidate): Promise<ProbeResult> =>
      Promise.resolve({ candidate, outcome: 'refused', detail: '', engine: null });
    const result = await discoverEngine(environment(), 'unix:///mine.sock', probe);
    expect(result.results.map((r) => r.candidate.label)).toEqual(['Your setting']);
    const invalid = await discoverEngine(environment(), 'ssh://far', probe);
    expect(invalid.results).toEqual([]);
    expect(invalid.invalid[0]?.reason).toMatch(/not supported/);
  });

  it('negotiates the API version with old and new engines', () => {
    expect(negotiateApiVersion({ ApiVersion: '1.41', MinAPIVersion: '1.24' })).toBe('1.41');
    expect(negotiateApiVersion({ ApiVersion: '1.45', MinAPIVersion: '1.24' })).toBe('1.45');
    expect(negotiateApiVersion({ ApiVersion: '1.52', MinAPIVersion: '1.44' })).toBe('1.47');
    expect(negotiateApiVersion({ ApiVersion: '1.40', MinAPIVersion: '1.12' })).toBeNull();
    expect(negotiateApiVersion({ ApiVersion: '1.60', MinAPIVersion: '1.50' })).toBeNull();
  });

  it('names engines from what they report', () => {
    const at = (label: string, product: string | null): Candidate => ({
      label,
      endpoint: { kind: 'unix', path: '/s' },
      product,
    });
    expect(
      identifyEngine(
        at('Docker Engine', null),
        { Version: '26', ApiVersion: '1.45', Components: [{ Name: 'Engine' }] },
        { SecurityOptions: ['name=seccomp'] },
        '1.45',
      ),
    ).toMatchObject({
      name: 'Docker Engine',
      kind: 'docker',
      rootless: false,
      virtualized: false,
    });
    expect(
      identifyEngine(
        at('DOCKER_HOST', null),
        { Version: '28', ApiVersion: '1.48', Platform: { Name: 'Docker Desktop 4.40.0 (1)' } },
        null,
        '1.47',
      ).name,
    ).toBe('Docker Desktop');
    expect(
      identifyEngine(at('Colima', 'Colima'), { Version: '27', ApiVersion: '1.47' }, null, '1.47'),
    ).toMatchObject({ name: 'Colima', virtualized: true });
    expect(
      identifyEngine(
        at('x', null),
        { Version: '26', ApiVersion: '1.45' },
        { SecurityOptions: ['name=rootless'] },
        '1.45',
      ).rootless,
    ).toBe(true);
  });
});

describe('probing real sockets', () => {
  const dirs: string[] = [];
  const servers: http.Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  async function fakeEngine(handler: http.RequestListener): Promise<string> {
    const dir = mkdtempSync(path.join(tmpdir(), 'kozmo-sock-'));
    dirs.push(dir);
    const socket = path.join(dir, 'engine.sock');
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    return socket;
  }

  it.skipIf(process.platform === 'win32')(
    'identifies a Docker-like engine on a Unix socket',
    async () => {
      const socket = await fakeEngine((req, res) => {
        if (req.url === '/_ping') {
          res.end('OK');
          return;
        }
        if (req.url === '/version') {
          res.end(
            JSON.stringify({
              Version: '26.1.5',
              ApiVersion: '1.45',
              MinAPIVersion: '1.24',
              Os: 'linux',
              Components: [{ Name: 'Engine' }],
            }),
          );
          return;
        }
        if (req.url === '/v1.45/info') {
          res.end(JSON.stringify({ SecurityOptions: ['name=seccomp'] }));
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
      const result = await probeCandidate({
        label: 'test',
        endpoint: { kind: 'unix', path: socket },
        product: null,
      });
      expect(result.outcome).toBe('found');
      expect(result.engine).toMatchObject({
        name: 'Docker Engine',
        apiVersion: '1.45',
        version: '26.1.5',
      });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'reports Windows containers and refused or forbidden sockets',
    async () => {
      const windows = await fakeEngine((req, res) => {
        if (req.url === '/_ping') {
          res.end('OK');
          return;
        }
        res.end(JSON.stringify({ Version: '28', ApiVersion: '1.48', Os: 'windows' }));
      });
      expect(
        (
          await probeCandidate({
            label: 'w',
            endpoint: { kind: 'unix', path: windows },
            product: null,
          })
        ).outcome,
      ).toBe('unsupported');
      const missing = path.join(tmpdir(), `kozmo-none-${process.pid}.sock`);
      expect(
        (
          await probeCandidate({
            label: 'm',
            endpoint: { kind: 'unix', path: missing },
            product: null,
          })
        ).outcome,
      ).toBe('absent');
      if (process.getuid?.() !== 0) {
        const forbidden = await fakeEngine((_req, res) => res.end('OK'));
        chmodSync(forbidden, 0o000);
        expect(
          (
            await probeCandidate({
              label: 'f',
              endpoint: { kind: 'unix', path: forbidden },
              product: null,
            })
          ).outcome,
        ).toBe('denied');
      }
    },
  );
});

describe('the engine service', () => {
  it('reports found, gone and back, and explains what is missing', async () => {
    let available = true;
    const changes: string[] = [];
    const candidate: Candidate = {
      label: 'Docker Engine',
      endpoint: { kind: 'unix', path: '/var/run/docker.sock' },
      product: null,
    };
    const service = new EngineService({
      environment: () => environment(),
      explicitEndpoint: () => null,
      log: () => undefined,
      onChange: (status) => changes.push(status.state),
      discover: () =>
        Promise.resolve(
          available
            ? {
                engine: identifyEngine(
                  candidate,
                  { Version: '26', ApiVersion: '1.45' },
                  null,
                  '1.45',
                ),
                results: [{ candidate, outcome: 'found', detail: '', engine: null }],
                invalid: [],
              }
            : {
                engine: null,
                results: [{ candidate, outcome: 'absent', detail: '', engine: null }],
                invalid: [],
              },
        ),
    });
    expect((await service.check()).state).toBe('found');
    expect((await service.connect()).engine.name).toBe('Docker Engine');
    available = false;
    const { EngineError } = await import('../../../../src/main/computers/engine/errors');
    service.noteFailure(new EngineError('not-found', 'no such container'));
    expect(service.status().state).toBe('found');
    service.noteFailure(new EngineError('unreachable', 'gone'));
    await new Promise((r) => setTimeout(r, 10));
    expect(service.status()).toMatchObject({
      state: 'missing',
      installHint: expect.stringMatching(/Docker Engine/) as unknown as string,
    });
    await expect(service.connect()).rejects.toMatchObject({ code: 'ENGINE_MISSING' });
    available = true;
    await service.check();
    expect(changes).toEqual(['found', 'missing', 'found']);
    service.close();
  });

  it('says when the user may not use the engine', async () => {
    const candidate: Candidate = {
      label: 'Docker Engine',
      endpoint: { kind: 'unix', path: '/var/run/docker.sock' },
      product: null,
    };
    const service = new EngineService({
      environment: () => environment(),
      explicitEndpoint: () => null,
      log: () => undefined,
      onChange: () => undefined,
      discover: () =>
        Promise.resolve({
          engine: null,
          results: [{ candidate, outcome: 'denied', detail: 'EACCES', engine: null }],
          invalid: [],
        }),
    });
    const status = await service.check();
    expect(status.state).toBe('error');
    if (process.platform === 'linux') expect(status.error?.message).toMatch(/docker" group/);
    expect(status.attempts).toEqual([
      { label: 'Docker Engine', endpoint: 'unix:///var/run/docker.sock', outcome: 'denied' },
    ]);
  });
});
