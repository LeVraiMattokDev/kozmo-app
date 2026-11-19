import { describe, expect, it } from 'vitest';
import { apiCalls, apiEvents, callNames, eventNames, isCallName } from '../../../src/shared/api';
import {
  KozmoError,
  defaultErrorMessages,
  errorCodes,
  toUserError,
} from '../../../src/shared/errors';
import {
  createApiClient,
  dispatchCall,
  type CallHandlers,
  type KozmoBridge,
} from '../../../src/shared/ipc';
import {
  ComputerPathSchema,
  ItemSchema,
  ProviderManifestSchema,
  defaultAutonomyFor,
} from '../../../src/shared/model';
import { allProviders, resolveAgentLaunch } from '../../../src/main/providers';
import { fakeProvider } from '../../../src/main/providers/fake';

describe('model schemas', () => {
  it.each(['/', '/root', '/a/b.txt', '/shared/x y'])('accepts the computer path %s', (p) => {
    expect(ComputerPathSchema.safeParse(p).success).toBe(true);
  });
  it.each(['', 'a', '/a/../b', '/..', 'C:\\x', '/a\\b', '/a\0'])(
    'rejects the computer path %j',
    (p) => {
      expect(ComputerPathSchema.safeParse(p).success).toBe(false);
    },
  );

  it('discriminates items by type', () => {
    const base = { id: 'i1', conversationId: 'c1', turnId: 't1', seq: 0, createdAt: 0 };
    expect(ItemSchema.safeParse({ ...base, type: 'bot-message', text: 'hi' }).success).toBe(true);
    expect(ItemSchema.safeParse({ ...base, type: 'bot-message' }).success).toBe(false);
    expect(ItemSchema.safeParse({ ...base, type: 'mystery', text: 'hi' }).success).toBe(false);
  });

  it('defaults autonomy by computer kind', () => {
    expect(defaultAutonomyFor('container')).toBe('full');
    expect(defaultAutonomyFor('local')).toBe('ask');
  });
});

describe('errors', () => {
  it('has a user-safe message for every code', () => {
    for (const code of errorCodes) expect(defaultErrorMessages[code].length).toBeGreaterThan(5);
  });
  it('never leaks raw errors', () => {
    expect(toUserError(new Error('ENOENT /home/secret'))).toEqual({
      code: 'INTERNAL',
      message: defaultErrorMessages.INTERNAL,
    });
    expect(toUserError(new KozmoError('NOT_FOUND', 'Gone.', { detail: '/home/secret' }))).toEqual({
      code: 'NOT_FOUND',
      message: 'Gone.',
    });
  });
});

describe('API contract', () => {
  it('defines schemas for every call and event', () => {
    expect(callNames.length).toBeGreaterThan(60);
    for (const name of callNames) {
      expect(apiCalls[name].input).toBeDefined();
      expect(apiCalls[name].output).toBeDefined();
    }
    expect(eventNames).toContain('item.upsert');
    expect(Object.keys(apiEvents)).toEqual(eventNames);
    expect(isCallName('constructor')).toBe(false);
    expect(isCallName('bots.list')).toBe(true);
  });

  it('round-trips calls and errors through envelopes', async () => {
    const handlers = {
      'bots.get': () => {
        throw new KozmoError('NOT_FOUND', 'No such bot.');
      },
      'app.quit': () => null,
    } as unknown as CallHandlers<void>;
    const listeners: ((name: string, payload: unknown) => void)[] = [];
    const bridge: KozmoBridge = {
      invoke: (name, input) =>
        dispatchCall(handlers, name, input, undefined, {
          validateOutput: true,
          onUnexpectedError: () => undefined,
        }),
      subscribe: (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
    };
    const errors: unknown[] = [];
    const api = createApiClient(bridge, (_, error) => errors.push(error));
    await expect(api.invoke('app.quit', {})).resolves.toBeNull();
    await expect(api.invoke('bots.get', { botId: 'b1' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'No such bot.',
    });
    await expect(api.invoke('bots.get', { botId: 'bad id!' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });

    const received: unknown[] = [];
    const off = api.on('bot.removed', (payload) => received.push(payload.botId));
    api.on('bot.removed', () => {
      throw new Error('listener bug');
    });
    listeners[0]?.('bot.removed', { botId: 'b1' });
    listeners[0]?.('not.an.event', {});
    off();
    listeners[0]?.('bot.removed', { botId: 'b2' });
    expect(received).toEqual(['b1']);
    expect(errors).toHaveLength(2);
  });
});

describe('providers', () => {
  it('validates every manifest', () => {
    for (const manifest of allProviders)
      expect(ProviderManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('resolves launch variables and model selection', () => {
    const launch = resolveAgentLaunch(
      fakeProvider,
      { agentCommand: null, model: null, autonomy: 'ask' },
      'local',
      { node: '/bin/node', fakeAgent: '/x/agent.mjs', home: '/h', authDir: '/a' },
    );
    expect(launch).toEqual({
      command: '/bin/node',
      args: ['/x/agent.mjs'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      sessionMode: null,
    });
    const withArg = resolveAgentLaunch(
      { ...fakeProvider, modelSelection: { kind: 'arg', flag: '--model' } },
      { agentCommand: null, model: 'm1', autonomy: 'full' },
      'local',
      { node: 'n', fakeAgent: 'f', home: 'h', authDir: 'a' },
    );
    expect(withArg.args).toEqual(['f', '--model', 'm1']);
  });
});
