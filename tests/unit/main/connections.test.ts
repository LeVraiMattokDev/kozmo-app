/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- asymmetric matchers are typed any */
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KozmoError } from '../../../src/shared/errors';
import type { Bot, FileEntry } from '../../../src/shared/model';
import type { Computer, ExecResult, RunSpec } from '../../../src/main/computers/computer';
import { EngineNames } from '../../../src/main/computers/container/spec';
import { ToolsVolume } from '../../../src/main/computers/container/tools';
import { EngineService } from '../../../src/main/computers/engine/service';
import { ComputerRegistry } from '../../../src/main/computers/registry';
import { ConnectionService } from '../../../src/main/connections/service';
import { ProviderRegistry } from '../../../src/main/providers';
import { Database } from '../../../src/main/storage/database';
import { Store } from '../../../src/main/storage/store';
import { makeBot } from './fixtures';
import { EventLog, computerDir, fakePlatform, removeDir } from './harness';

/** A computer that records what is done to it. */
class RecordingComputer implements Computer {
  readonly id = 'c1';
  readonly homePath = '/root';
  readonly execs: string[] = [];
  readonly written = new Map<string, string>();
  constructor(readonly kind: 'container' | 'local') {}
  readonly files = {
    list: (): Promise<FileEntry[]> => Promise.resolve([]),
    stat: (): Promise<FileEntry> => Promise.reject(new KozmoError('FILE_NOT_FOUND')),
    read: (p: string) => {
      const text = this.written.get(p);
      return text === undefined
        ? Promise.reject(new KozmoError('FILE_NOT_FOUND'))
        : Promise.resolve({
            data: new TextEncoder().encode(text),
            sizeBytes: text.length,
            truncated: false,
          });
    },
    write: (p: string, data: Uint8Array | string) => {
      this.written.set(p, typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    rename: (p: string) => Promise.resolve(p),
    remove: () => Promise.resolve(),
    upload: (p: string) => Promise.resolve(p),
    download: () => Promise.resolve(),
  };
  state(): 'running' {
    return 'running';
  }
  ensure(): Promise<void> {
    return Promise.resolve();
  }
  start(): Promise<void> {
    return Promise.resolve();
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
  exec(spec: RunSpec): Promise<ExecResult> {
    this.execs.push([spec.command, ...spec.args].join(' '));
    return Promise.resolve({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      truncated: false,
      timedOut: false,
    });
  }
  spawn(): never {
    throw new Error('not used');
  }
  openTerminal(): never {
    throw new Error('not used');
  }
  stats(): never {
    throw new Error('not used');
  }
  destroy(): Promise<void> {
    return Promise.resolve();
  }
  settle(): Promise<void> {
    return Promise.resolve();
  }
  lastActivityAt(): number {
    return 0;
  }
  toAgentPath(p: string): string {
    return p;
  }
  fromAgentPath(p: string): string {
    return p;
  }
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) removeDir(d);
});

function setup(options: { keychain?: boolean; localCheck?: boolean; found?: string[] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kozmo-conn-'));
  dirs.push(dir);
  const store = new Store(Database.open(path.join(dir, 'k.db')));
  const events = new EventLog();
  const providers = new ProviderRegistry({
    includeDevelopment: true,
    findProgram: (n) => ((options.found ?? []).includes(n) ? `/bin/${n}` : null),
  });
  const names = new EngineNames('kozmo-test-', 'owner');
  const engine = new EngineService({
    environment: () => ({
      platform: 'linux',
      env: {},
      homedir: '/h',
      readFile: () => null,
      exists: () => false,
    }),
    explicitEndpoint: () => null,
    discover: () => Promise.resolve({ engine: null, results: [], invalid: [] }),
    onChange: () => undefined,
    log: () => undefined,
  });
  const limits = { memoryBytes: 1, pids: 1, cpus: 1 };
  const tools = new ToolsVolume({
    computerDir,
    names,
    instanceId: 'i',
    limits,
    log: () => undefined,
  });
  const computers = new ComputerRegistry(store, events, dir, {
    context: {
      engine,
      tools,
      names,
      instanceId: 'i',
      hostUser: null,
      log: () => undefined,
      hiddenHostPaths: () => [],
    },
    config: () => ({ image: tools.baseImage, sharedFolders: [], authVolumes: [], limits }),
  });
  const closed: string[] = [];
  const platform = fakePlatform();
  const service = new ConnectionService({
    store,
    providers,
    events,
    secrets: { ...platform.secrets, isAvailable: () => Promise.resolve(options.keychain ?? true) },
    engine,
    tools,
    names,
    instanceId: 'i',
    limits,
    computers,
    closeProviderAgents: (id) => {
      closed.push(id);
      return Promise.resolve();
    },
    runLocalCheck: () => Promise.resolve(options.localCheck ?? true),
    nodeExecutable: '/electron',
    fakeAgentPath: path.resolve('tests/fake-agent/agent.mjs'),
    newId: () => randomUUID(),
    now: () => 1000,
    log: () => undefined,
  });
  return { service, store, events, closed };
}

const bot = (providerId: string): Bot => makeBot({ providerId });

describe('credential delivery', () => {
  it('gives an API key to the agent in its environment only, and asks Codex to authenticate with it', async () => {
    const { service, store, closed } = setup();
    await service.setApiKey('codex', 'sk-test-key');
    expect(closed).toEqual(['codex']);
    expect(store.getConnection('codex')).toMatchObject({
      state: 'connected',
      method: 'api-key',
      verified: false,
    });
    expect(Buffer.from(store.getSecret('codex') ?? []).toString()).toBe('enc:sk-test-key');
    const computer = new RecordingComputer('container');
    const prepared = await service.prepareAgent(bot('codex'), computer);
    expect(prepared.env).toEqual({ OPENAI_API_KEY: 'sk-test-key' });
    expect(prepared.authenticateWithApiKey).toBe(true);
    expect(computer.execs).toEqual([]);
    expect([...computer.written.keys()]).toEqual([]);
    // Another provider's agent never gets it.
    expect((await service.prepareAgent(bot('claude'), computer)).env).toEqual({});
  });

  it('routes keys of several vendors to the right variable', async () => {
    const { service } = setup();
    await service.setApiKey('pi', 'sk-or-v1-abc');
    expect((await service.prepareAgent(bot('pi'), new RecordingComputer('container'))).env).toEqual(
      { OPENROUTER_API_KEY: 'sk-or-v1-abc' },
    );
  });

  it('injects Claude’s subscription token as an environment variable, on any computer', async () => {
    const { service } = setup();
    await expect(
      service.setSubscriptionToken('claude', 'sk-ant-api03-not-a-token'),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.setSubscriptionToken('codex', 'x')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    const token = `sk-ant-oat01-${'a'.repeat(60)}`;
    await service.setSubscriptionToken('claude', token);
    for (const kind of ['container', 'local'] as const) {
      const computer = new RecordingComputer(kind);
      expect((await service.prepareAgent(bot('claude'), computer)).env).toEqual({
        CLAUDE_CODE_OAUTH_TOKEN: token,
      });
      expect(computer.written.size).toBe(0);
    }
  });

  it('links the shared credential file into a container bot’s home', async () => {
    const { service, store } = setup();
    store.saveConnection({
      providerId: 'opencode',
      state: 'connected',
      method: 'subscription',
      detail: null,
      error: null,
      checkedAt: 1,
      verified: false,
      verifiedAt: null,
    });
    const computer = new RecordingComputer('container');
    const prepared = await service.prepareAgent(bot('opencode'), computer);
    expect(prepared.env).toEqual({});
    expect(computer.execs).toHaveLength(1);
    expect(computer.execs[0]).toContain(
      '/root/.local/share/opencode/auth.json /opt/kozmo-auth/opencode/auth.json',
    );
    // Never on a local computer: the person's own sign-in is used there.
    const local = new RecordingComputer('local');
    await service.prepareAgent(bot('opencode'), local);
    expect(local.execs).toEqual([]);
  });

  it('takes a shared credential away from bots when disconnect could not reach the engine', async () => {
    const { service, store } = setup();
    store.saveConnection({
      providerId: 'opencode',
      state: 'connected',
      method: 'subscription',
      detail: null,
      error: null,
      checkedAt: 1,
      verified: false,
      verifiedAt: null,
    });
    // The engine does not answer, so the auth volume's file cannot be removed now.
    await service.disconnect('opencode');
    const computer = new RecordingComputer('container');
    await service.prepareAgent(bot('opencode'), computer);
    expect(computer.execs).toEqual([
      'rm -f /root/.local/share/opencode/auth.json /opt/kozmo-auth/opencode/auth.json',
    ]);
  });

  it('copies Gemini’s credential file with its setting, and removes copies once disconnected', async () => {
    const { service, store, events } = setup();
    const platform = fakePlatform();
    store.saveConnection({
      providerId: 'gemini',
      state: 'connected',
      method: 'subscription',
      detail: null,
      error: null,
      checkedAt: 1,
      verified: false,
      verifiedAt: null,
    });
    store.setSecret('gemini', await platform.secrets.encrypt('{"refresh_token":"r"}'));
    const computer = new RecordingComputer('container');
    computer.written.set(
      '/root/.gemini/settings.json',
      JSON.stringify({ ui: { theme: 'x' }, security: { other: 1 } }),
    );
    await service.prepareAgent(bot('gemini'), computer);
    expect(computer.written.get('/root/.gemini/oauth_creds.json')).toBe('{"refresh_token":"r"}');
    expect(computer.execs).toContain('chmod 600 /root/.gemini/oauth_creds.json');
    expect(JSON.parse(computer.written.get('/root/.gemini/settings.json') ?? '{}')).toEqual({
      ui: { theme: 'x' },
      security: { other: 1, auth: { selectedType: 'oauth-personal' } },
    });
    const disconnected = await service.disconnect('gemini');
    expect(disconnected).toMatchObject({ state: 'disconnected', method: null });
    expect(store.getSecret('gemini')).toBeNull();
    const after = new RecordingComputer('container');
    await service.prepareAgent(bot('gemini'), after);
    expect(after.execs).toEqual(['rm -f /root/.gemini/oauth_creds.json']);
    expect(events.of('connection.changed').at(-1)?.connection.state).toBe('disconnected');
  });

  it('refuses to store secrets when no secret storage is available', async () => {
    const { service } = setup({ keychain: false });
    await expect(service.setApiKey('claude', 'sk-ant-x')).rejects.toMatchObject({
      code: 'SECURE_STORAGE_UNAVAILABLE',
    });
  });

  it('copies the fake agent into a container computer', async () => {
    const { service } = setup();
    const computer = new RecordingComputer('container');
    const prepared = await service.prepareAgent(bot('fake'), computer);
    expect(prepared.variables).toMatchObject({
      node: '/opt/kozmo/bin/node',
      fakeAgent: '/root/.kozmo/fake-agent.mjs',
    });
    expect(computer.written.get('/root/.kozmo/fake-agent.mjs')).toContain('Agent Client Protocol');
  });
});

describe('connection checks', () => {
  it('never call a credential verified before a turn succeeded with it', async () => {
    const { service } = setup();
    await service.setApiKey('claude', 'sk-ant-x');
    expect(await service.check('claude')).toMatchObject({ state: 'connected', verified: false });
    service.markVerified('claude');
    expect(service.get('claude')).toMatchObject({ verified: true, verifiedAt: 1000 });
    expect(await service.check('claude')).toMatchObject({ state: 'connected', verified: true });
    await service.setApiKey('claude', 'sk-ant-y');
    expect(service.get('claude').verified).toBe(false);
  });

  it('say what to install, or that the program here is not signed in, for local sign-in', async () => {
    const missing = setup({ found: [] });
    expect((await missing.service.check('codex')).error?.message).toMatch(
      /not installed on this machine/,
    );
    const signedOut = setup({ found: ['codex-acp'], localCheck: false });
    expect(await signedOut.service.check('codex')).toMatchObject({
      state: 'disconnected',
      error: { code: 'NOT_SIGNED_IN' },
    });
    const signedIn = setup({ found: ['codex-acp'], localCheck: true });
    expect(await signedIn.service.check('codex')).toMatchObject({
      state: 'connected',
      method: 'local-login',
    });
  });

  it('report an engine problem when a shared credential cannot be looked at', async () => {
    const { service, store } = setup();
    store.saveConnection({
      providerId: 'codex',
      state: 'connected',
      method: 'subscription',
      detail: null,
      error: null,
      checkedAt: 1,
      verified: false,
      verifiedAt: null,
    });
    expect(await service.check('codex')).toMatchObject({
      state: 'error',
      error: { code: 'ENGINE_MISSING' },
    });
  });

  it('only start sign-in sessions for subscriptions', () => {
    const { service } = setup();
    expect(() => service.startSignIn('claude', 'api-key', { cols: 80, rows: 24 })).toThrow(
      /Paste the API key/,
    );
    expect(() => service.startSignIn('custom', 'subscription', { cols: 80, rows: 24 })).toThrow(
      KozmoError,
    );
    expect(() => service.signInInput('nope', 'x')).toThrow(/ended/);
  });

  it('end a sign-in that cannot reach an engine with a plain error', async () => {
    const { service, events } = setup();
    const session = service.startSignIn('codex', 'subscription', { cols: 80, rows: 24 });
    expect(session).toMatchObject({
      state: 'running',
      link: null,
      instructions: expect.stringContaining('ChatGPT') as unknown as string,
    });
    await events.waitFor(
      () => events.of('signIn.changed').some((e) => e.session.state === 'failed'),
      5000,
      'failed',
    );
    expect(events.of('signIn.changed').at(-1)?.session.error?.code).toBe('NOT_SIGNED_IN');
    expect(events.of('signIn.output')[0]?.data).toContain('Preparing');
  });
});
