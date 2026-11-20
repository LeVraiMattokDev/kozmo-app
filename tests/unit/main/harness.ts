import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  CallInput,
  CallName,
  CallOutput,
  EventName,
  EventPayload,
} from '../../../src/shared/api';
import { KozmoError } from '../../../src/shared/errors';
import { checkEventPayload, dispatchCall, type EventSink } from '../../../src/shared/ipc';
import { Core, type CoreOptions, type Platform } from '../../../src/main/core';
import type { AgentTimeouts } from '../../../src/main/agents/manager';

export const fakeAgentPath = path.resolve('tests/fake-agent/agent.mjs');
export const computerDir = path.resolve('computer');

export interface RecordedEvent {
  name: EventName;
  payload: unknown;
  at: number;
}

export class EventLog implements EventSink {
  readonly events: RecordedEvent[] = [];
  readonly #waiters: { check: () => boolean; resolve: () => void }[] = [];

  emit<E extends EventName>(name: E, payload: EventPayload<E>): void {
    const problem = checkEventPayload(name, payload);
    if (problem) throw new Error(`Event ${name} does not match its schema: ${problem}`);
    this.events.push({ name, payload, at: performance.now() });
    for (const waiter of [...this.#waiters]) {
      if (waiter.check()) {
        this.#waiters.splice(this.#waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  }

  of<E extends EventName>(name: E): EventPayload<E>[] {
    return this.events.filter((e) => e.name === name).map((e) => e.payload as EventPayload<E>);
  }

  waitFor(check: () => boolean, timeoutMs = 15_000, label = 'condition'): Promise<void> {
    if (check()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${label}`)),
        timeoutMs,
      );
      this.#waiters.push({
        check,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
  }
}

export function fakePlatform(overrides: Partial<Platform> = {}): Platform {
  return {
    isDevelopment: true,
    appVersion: '0.0.0-test',
    electronVersion: 'test',
    chromeVersion: 'test',
    openExternal: () => Promise.resolve(),
    copyText: () => Promise.resolve(),
    pickFolder: () => Promise.resolve(null),
    pickFilesToUpload: () => Promise.resolve([]),
    pickSaveLocation: () => Promise.resolve(null),
    window: {
      getState: () => ({ maximized: false, fullScreen: false, focused: true }),
      minimize: () => undefined,
      toggleMaximize: () => undefined,
      close: () => undefined,
    },
    quit: () => undefined,
    secrets: {
      isAvailable: () => Promise.resolve(true),
      storage: () => Promise.resolve('keychain'),
      encrypt: (text) => Promise.resolve(new TextEncoder().encode(`enc:${text}`)),
      decrypt: (data) => Promise.resolve(new TextDecoder().decode(data).slice(4)),
    },
    ...overrides,
  };
}

export interface TestCore {
  core: Core;
  events: EventLog;
  dataDir: string;
  call<C extends CallName>(name: C, input: CallInput<C>): Promise<CallOutput<C>>;
  close(): Promise<void>;
}

export function createTestCore(
  options: {
    dataDir?: string;
    timeouts?: Partial<AgentTimeouts>;
    platform?: Partial<Platform>;
    core?: Partial<CoreOptions>;
  } = {},
): TestCore {
  const dataDir = options.dataDir ?? mkdtempSync(path.join(tmpdir(), 'kozmo-core-'));
  const events = new EventLog();
  const core = new Core({
    dataDir,
    platform: fakePlatform(options.platform),
    events,
    nodeExecutable: process.execPath,
    fakeAgentPath,
    includeDevelopmentProviders: true,
    timeouts: {
      cancelGraceMs: 800,
      inactivityMs: 60_000,
      initializeMs: 10_000,
      sessionMs: 10_000,
      ...options.timeouts,
    },
    log: () => undefined,
    computerDir,
    enginePrefix: 'kozmo-test-',
    // Unit tests never reach a real engine or a real agent program on this machine.
    discover: () => Promise.resolve({ engine: null, results: [], invalid: [] }),
    findProgram: () => null,
    ...options.core,
  });
  let closed = false;
  return {
    core,
    events,
    dataDir,
    // Goes through the same validation as IPC, including output validation.
    async call(name, input) {
      const envelope = await dispatchCall(core.handlers, name, input, undefined, {
        validateOutput: true,
        onUnexpectedError: (n, error) => {
          throw new Error(`Unexpected error in ${n}: ${String(error)}`);
        },
      });
      if (!envelope.ok) throw KozmoError.fromUserError(envelope.error);
      return envelope.value as never;
    },
    async close() {
      if (closed) return;
      closed = true;
      await core.shutdown();
    },
  };
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export const avatar = {
  body: 'round',
  face: 'smile',
  palette: 'ocean',
  accessory: 'none',
} as const;

export async function createFakeBot(
  t: TestCore,
  overrides: Partial<CallInput<'bots.create'>> = {},
): Promise<{ botId: string; conversationId: string; computerId: string }> {
  const bot = await t.call('bots.create', {
    name: 'Ada',
    avatar,
    role: 'Tester',
    instructions: 'Answer briefly.',
    providerId: 'fake',
    model: null,
    autonomy: null,
    computer: { kind: 'local', folderToken: null },
    agentCommand: null,
    ...overrides,
  });
  const conversation = await t.call('conversations.create', { botId: bot.id, title: null });
  return { botId: bot.id, conversationId: conversation.id, computerId: bot.computerId };
}
