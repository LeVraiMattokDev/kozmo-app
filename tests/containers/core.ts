import type { CallInput } from '../../src/shared/api';
import type { ComputerProgress, Item } from '../../src/shared/model';
import { probeCandidate } from '../../src/main/computers/engine/discovery';
import { avatar, createTestCore, removeDir, type TestCore } from '../unit/main/harness';
import { TEST_PREFIX, engineName, testCandidate } from './engine';

const gib = 1024 ** 3;

/** What the fake system dialogs answer next. */
export const dialogs: { folder: string | null; files: string[]; save: string | null } = {
  folder: null,
  files: [],
  save: null,
};

/** A core that uses the engine under test, with test names and modest limits. */
export function createContainerCore(
  options: { dataDir?: string; log?: (message: string) => void; enginePrefix?: string } = {},
): TestCore {
  return createTestCore({
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
    platform: {
      pickFolder: () => Promise.resolve(dialogs.folder),
      pickFilesToUpload: () => Promise.resolve(dialogs.files),
      pickSaveLocation: () => Promise.resolve(dialogs.save),
    },
    timeouts: { initializeMs: 120_000, sessionMs: 120_000, cancelGraceMs: 2000 },
    core: {
      enginePrefix: options.enginePrefix ?? TEST_PREFIX,
      discover: async () => {
        const result = await probeCandidate(testCandidate(), 5000);
        return { engine: result.engine, results: [result], invalid: [] };
      },
      containerLimits: { memoryBytes: 2 * gib, pids: 512, cpus: 2 },
      ...(options.log ? { log: options.log } : {}),
    },
  });
}

export async function closeCore(t: TestCore, erase = true): Promise<void> {
  if (erase) {
    for (const bot of await t.call('bots.list', { includeArchived: true })) {
      await t.call('bots.delete', { botId: bot.id, eraseFiles: true }).catch(() => undefined);
    }
  }
  await t.close();
  removeDir(t.dataDir);
}

export async function createContainerBot(
  t: TestCore,
  overrides: Partial<CallInput<'bots.create'>> = {},
): Promise<{ botId: string; computerId: string; conversationId: string }> {
  const bot = await t.call('bots.create', {
    name: 'Box',
    avatar,
    role: 'Tester',
    instructions: 'Answer briefly.',
    providerId: 'fake',
    model: null,
    autonomy: null,
    computer: { kind: 'container', image: null },
    agentCommand: null,
    ...overrides,
  });
  const conversation = await t.call('conversations.create', { botId: bot.id, title: null });
  return { botId: bot.id, computerId: bot.computerId, conversationId: conversation.id };
}

export function progressOf(t: TestCore, computerId: string): ComputerProgress[] {
  return t.events
    .of('computer.progress')
    .map((e) => e.progress)
    .filter((p) => p.computerId === computerId);
}

/** Sends a message and waits for its turn to finish; returns the turn's items. */
export async function sendAndWait(
  t: TestCore,
  conversationId: string,
  text: string,
  timeoutMs = 120_000,
): Promise<{ state: string; errorCode: string | null; items: Item[] }> {
  const { turn } = await t.call('conversations.send', { conversationId, text });
  const finished = (): boolean =>
    t.events
      .of('turn.changed')
      .some(
        (e) => e.turn.id === turn.id && ['completed', 'failed', 'cancelled'].includes(e.turn.state),
      );
  await t.events.waitFor(finished, timeoutMs, `turn of "${text}"`);
  const last = t.events
    .of('turn.changed')
    .filter((e) => e.turn.id === turn.id)
    .pop();
  const { items } = await t.call('conversations.items', {
    conversationId,
    beforeSeq: null,
    limit: 1000,
  });
  return {
    state: last?.turn.state ?? 'unknown',
    errorCode: last?.turn.error?.code ?? null,
    items: items.filter((i) => i.turnId === turn.id),
  };
}

export function botText(items: Item[]): string {
  return items.flatMap((i) => (i.type === 'bot-message' ? [i.text] : [])).join('');
}

export const isPodman = (): boolean => engineName() === 'podman';

/** Runs a shell command in a bot's computer. */
export async function sh(
  t: TestCore,
  computerId: string,
  command: string,
  timeoutMs = 600_000,
): Promise<{ code: number | null; out: string; err: string }> {
  const result = await t.core
    .liveComputer(computerId)
    .exec({ command: '/bin/sh', args: ['-c', command] }, { timeoutMs });
  return { code: result.exitCode, out: result.stdout, err: result.stderr };
}
