/**
 * A complete in-browser implementation of the Kozmo API, for `npm run dev:ui` and renderer
 * tests. It goes through the same schema validation as the real IPC (`dispatchCall`), keeps
 * everything in memory, and simulates a small team at work: streaming turns, thoughts, plans,
 * tool calls with diffs and terminal output, approvals, computers that start and fail, a
 * shell, a file system, and sign-ins.
 *
 * Scripted behaviour, chosen by the message text:
 * - "permission" or "approve": asks before running a command;
 * - "tools": reads, searches, edits with diffs, runs the tests, deletes, and a failed fetch;
 * - "plan": a plan whose steps progress while the bot works;
 * - "think": a streamed thought, then a reply;
 * - "error" or "crash": the turn fails with a notice;
 * - "notice": a warning notice, then a reply;
 * - "long": a long Markdown reply; "slow": a slow one;
 * - anything else: a short reply.
 *
 * URL parameters (dev:ui): `seed=empty`, `engine=missing|error`, `live=1`, `delay=<ms>`.
 */
import type { EventName, EventPayload, KozmoApi } from '../../shared/api';
import { KozmoError } from '../../shared/errors';
import {
  createApiClient,
  dispatchCall,
  type CallHandlers,
  type KozmoBridge,
} from '../../shared/ipc';
import {
  defaultAutonomyFor,
  defaultSettings,
  type Approval,
  type ApprovalRequestItem,
  type Avatar,
  type Bot,
  type BotActivity,
  type BotMessageItem,
  type Computer,
  type ComputerProgress,
  type Connection,
  type Conversation,
  type EngineStatus,
  type FileEntry,
  type FirstRunState,
  type Item,
  type ItemChange,
  type PlanItem,
  type Settings,
  type SignInSession,
  type ThoughtItem,
  type ToolCallItem,
  type DesktopStatus,
  type ModelPrice,
  type Price,
  type Routine,
  type TokenTotals,
  type Turn,
  type UsageSummary,
} from '../../shared/model';
import {
  failingRunOutput,
  flakyFixReply,
  genericReply,
  longReply,
  memoryText,
  mockProviders,
  planEntries,
  pricingReply,
  shellHelp,
  storageDiff,
  testDiff,
  testRunOutput,
  tool,
  type ToolSpec,
} from './mockContent';
import { samplePngBase64 } from './sampleImage';

export interface MockApiOptions {
  /** Milliseconds between streamed chunks. */
  chunkDelayMs?: number;
  /** Start with the scripted team (default) or empty. */
  seed?: boolean;
  /** What the container engine check finds (see `MockEngine`). */
  engine?: MockEngine;
  /** Start with one bot already streaming a reply. */
  live?: boolean;
  /** Logs failed listeners; defaults to `console.error`. */
  onListenerError?: (event: EventName, error: unknown) => void;
}

export function mockOptionsFromSearch(search: string): MockApiOptions {
  const params = new URLSearchParams(search);
  const engine = params.get('engine');
  const delay = Number(params.get('delay'));
  return {
    seed: params.get('seed') !== 'empty',
    ...(isMockEngine(engine) ? { engine } : {}),
    live: params.get('live') === '1',
    ...(Number.isFinite(delay) && delay > 0 ? { chunkDelayMs: delay } : {}),
  };
}

/**
 * Engine situations the mock can show:
 * - `found`: rootful Docker Engine; `podman`: rootless Podman;
 * - `missing`: nothing anywhere, with every place Kozmo looked;
 * - `error` (or `denied`): a Docker socket this user may not use;
 * - `flaky`: Docker that stops and comes back every few seconds, to see live changes.
 */
export type MockEngine = 'found' | 'podman' | 'missing' | 'error' | 'denied' | 'flaky';
const mockEngines: readonly MockEngine[] = [
  'found',
  'podman',
  'missing',
  'error',
  'denied',
  'flaky',
];
function isMockEngine(value: string | null): value is MockEngine {
  return mockEngines.some((e) => e === value);
}

const linuxAttempts = (
  found: 'docker' | 'podman' | 'none' | 'denied',
): EngineStatus['attempts'] => [
  {
    label: 'Docker Engine',
    endpoint: '/var/run/docker.sock',
    outcome: found === 'docker' ? 'found' : found === 'denied' ? 'denied' : 'absent',
  },
  { label: 'Docker rootless', endpoint: '/run/user/1000/docker.sock', outcome: 'absent' },
  {
    label: 'Podman',
    endpoint: '/run/user/1000/podman/podman.sock',
    outcome: found === 'podman' ? 'found' : found === 'none' ? 'refused' : 'absent',
  },
  { label: 'Podman (system)', endpoint: '/run/podman/podman.sock', outcome: 'absent' },
  { label: 'Docker Desktop', endpoint: '/home/you/.docker/desktop/docker.sock', outcome: 'absent' },
];

/** What `computer/bootstrap.sh` installs into the tools volume, in order. */
const mockToolSteps = [
  'Node.js 24.22.3',
  'tini 0.19.0',
  'ripgrep 14.1.1',
  'jq 1.8.1',
  'fd 10.2.0',
  'Claude Code',
  'Codex',
  'OpenCode',
  'Pi',
  'Gemini CLI',
  'Linking the tools',
];

const linuxInstallHint =
  'Install Docker Engine (docs.docker.com/engine/install) or Podman (podman.io), then start it. For Podman, also run: systemctl --user enable --now podman.socket';

/** The status the real core reports in each situation (`EngineService`). */
export function mockEngine(kind: MockEngine, now = Date.now()): EngineStatus {
  switch (kind) {
    case 'podman':
      return {
        state: 'found',
        name: 'Podman',
        version: '5.4.2',
        endpoint: '/run/user/1000/podman/podman.sock',
        installHint: null,
        error: null,
        kind: 'podman',
        rootless: true,
        attempts: linuxAttempts('podman'),
        checkedAt: now,
      };
    case 'missing':
      return {
        state: 'missing',
        name: null,
        version: null,
        endpoint: null,
        installHint: linuxInstallHint,
        error: {
          code: 'ENGINE_MISSING',
          message: new KozmoError('ENGINE_MISSING').message,
        },
        kind: null,
        rootless: null,
        attempts: linuxAttempts('none'),
        checkedAt: now,
      };
    case 'error':
    case 'denied':
      return {
        state: 'error',
        name: null,
        version: null,
        endpoint: null,
        installHint: linuxInstallHint,
        error: {
          code: 'ENGINE_MISSING',
          message:
            'A container engine was found at /var/run/docker.sock, but this user may not use it. Add yourself to the "docker" group (sudo usermod -aG docker $USER, then sign out and in again), or use rootless Podman.',
        },
        kind: null,
        rootless: null,
        attempts: linuxAttempts('denied'),
        checkedAt: now,
      };
    case 'found':
    case 'flaky':
      return {
        state: 'found',
        name: 'Docker Engine',
        version: '26.1.5',
        endpoint: '/var/run/docker.sock',
        installHint: null,
        error: null,
        kind: 'docker',
        rootless: false,
        attempts: linuxAttempts('docker'),
        checkedAt: now,
      };
  }
}

let idCounter = 0;
const newId = (prefix: string): string =>
  `${prefix}-${(++idCounter).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface MockFile {
  kind: 'file' | 'directory';
  content: string;
  encoding: 'text' | 'base64';
  modifiedAt: number;
}

interface RunningTurn {
  turn: Turn;
  timers: Set<ReturnType<typeof setTimeout>>;
  approval: Approval | null;
  onApproval: ((optionId: string | null) => void) | null;
}

interface MockTerminal {
  id: string;
  computerId: string;
  tty: boolean;
  cwd: string;
  line: string;
  prompt: () => string;
}

/** The in-memory backend. Exposed for tests that need to inspect it. */
type ContextUse = Pick<
  NonNullable<Turn['usage']>,
  'contextUsed' | 'contextSize' | 'costAmount' | 'costCurrency'
>;

/** The model each sample provider answers with. */
const mockModelOf: Readonly<Record<string, string>> = {
  claude: 'claude-opus-5-5',
  codex: 'gpt-5.5',
  gemini: 'gemini-3.1-pro-preview',
  opencode: 'opencode/big-pickle',
};

const mockBuiltInPrices: Readonly<Record<string, Price>> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'gpt-5.5': { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 5 },
  'gemini-3.1-pro-preview': { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2 },
};

export class MockBackend {
  readonly routines = new Map<string, Routine>();
  readonly desktops = new Map<string, DesktopStatus>();
  prices: Record<string, Price> = { ...mockBuiltInPrices };
  readonly customPrices = new Set<string>();
  readonly listeners = new Set<(name: string, payload: unknown) => void>();
  readonly bots = new Map<string, Bot>();
  readonly computers = new Map<string, Computer>();
  readonly conversations = new Map<string, Conversation>();
  readonly items = new Map<string, Item[]>();
  readonly turns = new Map<string, Turn[]>();
  readonly files = new Map<string, Map<string, MockFile>>();
  readonly connections = new Map<string, Connection>();
  readonly running = new Map<string, RunningTurn>();
  settings: Settings = { ...defaultSettings };
  firstRun: FirstRunState = {
    completed: false,
    steps: { engine: 'pending', connection: 'pending', bot: 'pending' },
  };
  engine: EngineStatus;
  readonly delay: number;
  readonly #pending = new Map<string, Map<string, ItemChange>>();

  constructor(options: MockApiOptions) {
    this.delay = options.chunkDelayMs ?? 24;
    this.engine = mockEngine(options.engine ?? 'found');
    if (options.engine === 'flaky') this.#flakyEngine();
    for (const provider of mockProviders) {
      this.connections.set(provider.id, {
        providerId: provider.id,
        state: 'disconnected',
        method: null,
        detail: null,
        error: null,
        checkedAt: null,
        verified: false,
        verifiedAt: null,
      });
    }
    this.connections.set('custom', {
      providerId: 'custom',
      state: 'connected',
      method: 'local-login',
      detail: null,
      error: null,
      checkedAt: null,
      verified: false,
      verifiedAt: null,
    });
    if (options.seed ?? true) {
      this.#seed();
      if (options.live) setTimeout(() => this.#startLive(), 600);
    }
  }

  emit<E extends EventName>(name: E, payload: EventPayload<E>): void {
    for (const listener of this.listeners) listener(name, payload);
  }

  /** Changes what the engine check finds and tells the interface, like the core's watcher. */
  setEngine(status: EngineStatus): void {
    this.engine = status;
    this.emit('engine.changed', { status });
  }

  /** Docker goes away after a while and comes back a little later, again and again. */
  #flakyEngine(): void {
    const stop = (): void => {
      // What the core reports when the socket stops answering: nothing usable found.
      this.setEngine({
        ...mockEngine('missing'),
        attempts: linuxAttempts('none').map((a) =>
          a.label === 'Docker Engine' ? { ...a, outcome: 'refused' as const } : a,
        ),
      });
      for (const computer of this.computers.values())
        if (computer.kind === 'container' && computer.state === 'running')
          this.setComputer({ ...computer, state: 'stopped' });
      setTimeout(back, 6000);
    };
    const back = (): void => {
      this.setEngine(mockEngine('found'));
      setTimeout(stop, 9000);
    };
    setTimeout(stop, 9000);
  }

  // --- Seed ------------------------------------------------------------------------------------

  #seed(): void {
    const now = Date.now();
    this.firstRun = { completed: true, steps: { engine: 'done', connection: 'done', bot: 'done' } };
    // Every connection state: verified, signed in but not verified yet, and expired.
    this.connections.set('claude', {
      providerId: 'claude',
      state: 'connected',
      method: 'subscription',
      detail: null,
      error: null,
      checkedAt: now - 2 * HOUR,
      verified: true,
      verifiedAt: now - 2 * HOUR,
    });
    this.connections.set('codex', {
      providerId: 'codex',
      state: 'connected',
      method: 'api-key',
      detail: null,
      error: null,
      checkedAt: now - 20 * MINUTE,
      verified: false,
      verifiedAt: null,
    });
    this.connections.set('gemini', {
      providerId: 'gemini',
      state: 'error',
      method: 'subscription',
      detail: null,
      error: {
        code: 'NOT_SIGNED_IN',
        message: 'The saved Google sign-in no longer works. Sign in again.',
      },
      checkedAt: now - 20 * MINUTE,
      verified: false,
      verifiedAt: null,
    });

    const ada = this.createBot({
      name: 'Ada',
      role: 'Researcher',
      instructions: 'Find sources, compare them, and summarise what matters in plain words.',
      providerId: 'claude',
      kind: 'container',
      avatar: { body: 'round', face: 'curious', palette: 'ocean', accessory: 'glasses' },
      state: 'running',
      createdAt: now - 30 * DAY,
    });
    const linus = this.createBot({
      name: 'Linus',
      role: 'Engineer',
      instructions: 'Keep the build green. Small, careful changes with tests.',
      providerId: 'claude',
      kind: 'local',
      avatar: { body: 'square', face: 'focus', palette: 'moss', accessory: 'headset' },
      state: 'running',
      createdAt: now - 29 * DAY,
    });
    const grace = this.createBot({
      name: 'Grace',
      role: 'Writer',
      instructions: 'Write launch notes and help pages in a warm, plain voice.',
      providerId: 'gemini',
      kind: 'container',
      avatar: { body: 'tall', face: 'cheeky', palette: 'rose', accessory: 'bow' },
      state: 'stopped',
      createdAt: now - 20 * DAY,
    });
    const mira = this.createBot({
      name: 'Mira',
      role: 'Operations',
      instructions: 'Watch the servers and the bills.',
      providerId: 'codex',
      kind: 'container',
      avatar: { body: 'wide', face: 'calm', palette: 'sun', accessory: 'cap' },
      state: 'error',
      createdAt: now - 12 * DAY,
    });
    this.createBot({
      name: 'Otto',
      role: 'Designer',
      instructions: 'Turn rough ideas into clean mock-ups.',
      providerId: 'claude',
      kind: 'container',
      avatar: { body: 'blob', face: 'sleepy', palette: 'iris', accessory: 'antenna' },
      state: 'creating',
      createdAt: now - 1 * HOUR,
    });
    const miraComputer = this.computers.get(mira.computerId);
    if (miraComputer)
      this.computers.set(miraComputer.id, {
        ...miraComputer,
        error: {
          code: 'COMPUTER_UNAVAILABLE',
          message:
            'The computer stopped unexpectedly while installing packages. Try again, or reset it.',
        },
      });
    const graceComputer = this.computers.get(grace.computerId);
    if (graceComputer)
      this.computers.set(graceComputer.id, {
        ...graceComputer,
        sharedFolders: [
          { name: 'website', hostPath: '/home/you/Projects/website', readOnly: false },
        ],
      });
    const adaComputer = this.computers.get(ada.computerId);
    if (adaComputer)
      this.computers.set(adaComputer.id, {
        ...adaComputer,
        sharedFolders: [
          { name: 'reports', hostPath: '/home/you/Documents/Reports', readOnly: true },
        ],
      });

    // Ada: research with a table, links and code.
    {
      const c = this.createConversation(ada.id, 'Competitor pricing review', now - 3 * HOUR);
      const t = this.seedTurn(c.id, now - 3 * HOUR, {
        contextUsed: 38_400,
        contextSize: 200_000,
        costAmount: 0.42,
        costCurrency: 'USD',
      });
      let at = now - 3 * HOUR;
      this.seedItem(c.id, t, at, {
        type: 'user-message',
        author: null,
        text: 'Can you check what our three closest competitors charge now? I heard Northwind raised prices.',
      });
      this.seedItem(c.id, t, (at += 4000), {
        type: 'thought',
        text: 'Start from the public pricing pages, then confirm dates in each changelog. Northwind first since that is the rumour.',
      });
      this.seedTool(
        c.id,
        t,
        (at += 3000),
        tool({
          kind: 'search',
          title: 'Search the web for “Northwind pricing change November”',
          input: 'Northwind pricing change November',
          output: '6 results',
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 3000),
        tool({
          kind: 'fetch',
          title: 'Fetch example.com/northwind/pricing',
          input: 'https://example.com/northwind/pricing',
          output: '200 OK · 48 KB',
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 3000),
        tool({
          kind: 'fetch',
          title: 'Fetch example.com/fabrikam/changelog',
          input: 'https://example.com/fabrikam/changelog',
          output: '200 OK · 112 KB',
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 3000),
        tool({
          kind: 'fetch',
          title: 'Fetch example.com/tailspin/pricing',
          input: 'https://example.com/tailspin/pricing',
          status: 'failed',
          output: 'The page took too long to answer (30 s). Using the copy from last week.',
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 3000),
        tool({
          kind: 'execute',
          title: 'Run python3 scripts/pricing.py',
          input: 'python3 scripts/pricing.py --since 2026-10-01 --out reports/pricing.csv',
          terminalOutput: 'Fetched 3 pages\nParsed 9 plans\nWrote reports/pricing.csv (9 rows)\n',
        }),
      );
      this.seedItem(c.id, t, at + 5000, { type: 'bot-message', text: pricingReply });
      const t2 = this.seedTurn(c.id, now - 2 * HOUR, null);
      this.seedItem(c.id, t2, now - 2 * HOUR, {
        type: 'user-message',
        author: null,
        text: 'Great. Keep an eye on Northwind and tell me if they change again.',
      });
      this.seedItem(c.id, t2, now - 2 * HOUR + 4000, {
        type: 'bot-message',
        text: 'Will do. I added a note to my memory to check their pricing page on the first Monday of each month, and I will tell you here when something changes.',
      });
      this.createConversation(ada.id, 'Weekly market notes', now - 2 * DAY);
      this.settings = { ...this.settings, chiefBotId: ada.id };
      const routines: Routine[] = [
        {
          id: newId('routine'),
          botId: ada.id,
          name: 'Morning market check',
          prompt:
            'Check the pricing pages of Northwind, Fabrikam and Contoso. Tell me only what changed since yesterday.',
          schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] },
          enabled: true,
          conversationId: null,
          createdByBotId: null,
          createdAt: now - 6 * DAY,
          lastRunAt: now - 5 * HOUR,
          lastStatus: 'completed',
          nextRunAt: now + 19 * HOUR,
        },
        {
          id: newId('routine'),
          botId: ada.id,
          name: 'Inbox sweep',
          prompt: 'Read the shared inbox folder and file each new document where it belongs.',
          schedule: { kind: 'interval', minutes: 120 },
          enabled: false,
          conversationId: null,
          createdByBotId: ada.id,
          createdAt: now - 2 * DAY,
          lastRunAt: now - 1 * DAY,
          lastStatus: 'failed',
          nextRunAt: null,
        },
      ];
      for (const routine of routines) this.routines.set(routine.id, routine);
      const archived = this.createConversation(ada.id, 'Sources for the Q3 report', now - 9 * DAY);
      this.conversations.set(archived.id, { ...archived, archivedAt: now - 8 * DAY });
    }

    // Linus: a debugging session with diffs, a failure, a plan, and a question waiting.
    {
      const c = this.createConversation(linus.id, 'Fix the flaky storage test', now - 25 * MINUTE);
      const t = this.seedTurn(c.id, now - 40 * MINUTE, {
        contextUsed: 61_200,
        contextSize: 200_000,
        costAmount: 0.87,
        costCurrency: 'USD',
      });
      let at = now - 40 * MINUTE;
      this.seedItem(c.id, t, at, {
        type: 'user-message',
        author: null,
        text: 'storage.test.ts fails about once in twenty runs on CI. Can you find out why and fix it?',
      });
      this.seedItem(c.id, t, (at += 3000), {
        type: 'plan',
        entries: planEntries.map((e) => ({ ...e, status: 'completed' as const })),
      });
      this.seedTool(
        c.id,
        t,
        (at += 2000),
        tool({
          kind: 'read',
          title: 'Read tests/storage.test.ts',
          input: 'tests/storage.test.ts',
          locations: [{ path: 'tests/storage.test.ts', line: 88 }],
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 2000),
        tool({
          kind: 'execute',
          title: 'Run npm test -- --repeat 200',
          input: 'npm test -- --repeat 200',
          status: 'failed',
          terminalOutput: failingRunOutput,
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 2000),
        tool({
          kind: 'search',
          title: 'Search for “flush(” in src',
          input: 'flush(',
          output: 'src/storage/queue.ts:17\nsrc/storage/store.ts:203\nsrc/agents/batcher.ts:58',
          locations: [{ path: 'src/storage/queue.ts', line: 17 }],
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 2000),
        tool({ kind: 'read', title: 'Read src/storage/queue.ts', input: 'src/storage/queue.ts' }),
      );
      this.seedItem(c.id, t, (at += 3000), {
        type: 'thought',
        text: 'Two callers can flush at once: the batcher on its timer and the store on shutdown. The second flush resolves immediately because #pending is already empty, so the caller reads before the first insert commits.',
      });
      this.seedTool(
        c.id,
        t,
        (at += 3000),
        tool({
          kind: 'edit',
          title: 'Edit src/storage/queue.ts',
          input: 'src/storage/queue.ts',
          diffs: [storageDiff],
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 2000),
        tool({
          kind: 'edit',
          title: 'Create tests/queue.test.ts',
          input: 'tests/queue.test.ts',
          diffs: [testDiff],
        }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 2000),
        tool({
          kind: 'execute',
          title: 'Run npm test -- --repeat 200',
          input: 'npm test -- --repeat 200',
          terminalOutput: testRunOutput,
        }),
      );
      this.seedItem(c.id, t, at + 4000, { type: 'bot-message', text: flakyFixReply });
      // A second turn, waiting for an answer.
      const t2 = this.seedTurn(c.id, now - 2 * MINUTE, null, 'waiting-approval');
      this.seedItem(c.id, t2, now - 2 * MINUTE, {
        type: 'user-message',
        author: null,
        text: 'Nice. Clean the build cache and run the whole suite once more before I merge.',
      });
      const pendingTool = this.seedTool(
        c.id,
        t2,
        now - 2 * MINUTE + 3000,
        tool({
          kind: 'execute',
          title: 'Run rm -rf node_modules/.cache',
          input: 'rm -rf node_modules/.cache',
          status: 'pending',
        }),
      );
      this.seedWaiting(c.id, t2, pendingTool, now - 2 * MINUTE + 3500);
      this.createConversation(linus.id, 'Upgrade to Electron 45', now - 3 * DAY);
      this.seedLongConversation(linus.id, now - 6 * DAY);
    }

    // Grace: blocked by her connection.
    {
      const c = this.createConversation(grace.id, 'Launch announcement draft', now - 1 * DAY);
      const t = this.seedTurn(c.id, now - 1 * DAY, null);
      this.seedItem(c.id, t, now - 1 * DAY, {
        type: 'user-message',
        author: null,
        text: 'Draft the launch post for Thursday. Keep it under 300 words.',
      });
      this.seedItem(c.id, t, now - 1 * DAY + 3000, {
        type: 'notice',
        level: 'error',
        code: 'NOT_SIGNED_IN',
        message: 'Gemini CLI is not signed in any more, so Grace could not start.',
      });
      const turns = this.turns.get(c.id) ?? [];
      this.turns.set(
        c.id,
        turns.map((x) =>
          x.id === t
            ? {
                ...x,
                state: 'failed' as const,
                stopReason: 'error' as const,
                error: { code: 'NOT_SIGNED_IN' as const, message: 'Gemini CLI is not signed in.' },
              }
            : x,
        ),
      );
    }

    // Mira: computer error, one old conversation.
    {
      const c = this.createConversation(mira.id, 'Monthly cloud bill', now - 4 * DAY);
      const t = this.seedTurn(c.id, now - 4 * DAY, null);
      this.seedItem(c.id, t, now - 4 * DAY, {
        type: 'user-message',
        author: null,
        text: 'Why did the cloud bill go up in October?',
      });
      this.seedItem(c.id, t, now - 4 * DAY + 5000, {
        type: 'bot-message',
        text: 'Storage grew by 40% after the backup policy changed on October 9: snapshots are now kept for 90 days instead of 30. That accounts for **$212 of the $260** increase. The rest is one larger database instance during the migration.',
      });
      this.seedItem(c.id, t, now - 4 * DAY + 6000, {
        type: 'notice',
        level: 'info',
        code: null,
        message: 'Mira’s computer was stopped after 30 idle minutes.',
      });
    }
  }

  /** 600 items of plausible work, for scrolling. */
  seedLongConversation(botId: string, start: number): void {
    const c = this.createConversation(botId, 'Refactor the build scripts', start);
    let at = start;
    for (let round = 0; round < 120; round++) {
      const t = this.seedTurn(c.id, at, {
        contextUsed: 20_000 + round * 1200,
        contextSize: 200_000,
        costAmount: null,
        costCurrency: null,
      });
      this.seedItem(c.id, t, at, {
        type: 'user-message',
        author: null,
        text: `Step ${round + 1}: ${['move the copy task into its own script', 'make the clean step cross-platform', 'cache the TypeScript build', 'split the packaging config', 'remove the unused postinstall hook'][round % 5]}.`,
      });
      this.seedItem(c.id, t, (at += 2000), {
        type: 'thought',
        text: 'Check which scripts call this first, so nothing breaks on Windows.',
      });
      this.seedTool(
        c.id,
        t,
        (at += 2000),
        tool({ kind: 'read', title: 'Read package.json', input: 'package.json' }),
      );
      this.seedTool(
        c.id,
        t,
        (at += 2000),
        tool({
          kind: 'execute',
          title: 'Run npm run build',
          input: 'npm run build',
          terminalOutput: `vite v8.3.8 building for production...\n✓ ${120 + round} modules transformed.\nout/renderer/index.html  0.6 kB\n✓ built in ${(1.2 + (round % 7) / 10).toFixed(1)}s\n`,
        }),
      );
      this.seedItem(c.id, t, (at += 3000), {
        type: 'bot-message',
        text: `Done with step ${round + 1}. The build still passes in ${(1.2 + (round % 7) / 10).toFixed(1)} s.\n\nI changed \`scripts/build.mjs\` and kept the old behaviour behind \`--legacy\` until we drop it.`,
      });
      at += 40 * MINUTE;
    }
  }

  #startLive(): void {
    const ada = [...this.bots.values()].find((b) => b.name === 'Ada');
    if (!ada) return;
    const conversationId = [...this.conversations.values()].find(
      (c) => c.botId === ada.id && c.archivedAt === null,
    )?.id;
    if (conversationId)
      this.send(conversationId, 'long tools: compare the three pricing pages again');
  }

  createBot(spec: {
    name: string;
    role: string;
    instructions: string;
    providerId: string;
    kind: 'local' | 'container';
    avatar: Avatar;
    state?: Computer['state'];
    createdAt?: number;
  }): Bot {
    const now = spec.createdAt ?? Date.now();
    const botId = newId('bot');
    const computerId = newId('computer');
    const computer: Computer = {
      id: computerId,
      botId,
      kind: spec.kind,
      state: spec.state ?? 'missing',
      image: spec.kind === 'container' ? 'docker.io/library/debian:13-slim' : null,
      localPath: spec.kind === 'local' ? `/home/you/Kozmo/${spec.name}` : null,
      homePath: spec.kind === 'container' ? '/root' : '/',
      sharedFolders: [],
      error: null,
      createdAt: now,
    };
    const bot: Bot = {
      id: botId,
      name: spec.name,
      avatar: spec.avatar,
      role: spec.role,
      instructions: spec.instructions,
      providerId: spec.providerId,
      model: null,
      autonomy: defaultAutonomyFor(spec.kind),
      computerId,
      agentCommand: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      position: Math.max(-1, ...[...this.bots.values()].map((b) => b.position)) + 1,
    };
    this.computers.set(computerId, computer);
    this.bots.set(botId, bot);
    this.files.set(computerId, seedFiles(computer.homePath, now));
    return bot;
  }

  createConversation(botId: string, title: string | null, at = Date.now()): Conversation {
    const conversation: Conversation = {
      id: newId('conversation'),
      botId,
      origin: null,
      title: title ?? 'New conversation',
      titleIsCustom: title !== null,
      agentSessionId: null,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
    };
    this.conversations.set(conversation.id, conversation);
    this.items.set(conversation.id, []);
    this.turns.set(conversation.id, []);
    return conversation;
  }

  /** Tokens a turn of this size would have spent, with the bot's provider and a priced model. */
  usageFor(conversationId: string, context: ContextUse): NonNullable<Turn['usage']> {
    const botId = this.conversations.get(conversationId)?.botId ?? '';
    const providerId = this.bots.get(botId)?.providerId ?? null;
    const used = context.contextUsed ?? 0;
    return {
      ...context,
      inputTokens: Math.round(used * 0.22),
      outputTokens: Math.round(used * 0.06),
      cacheReadTokens: Math.round(used * 0.9),
      cacheWriteTokens: Math.round(used * 0.12),
      providerId,
      model: providerId ? (mockModelOf[providerId] ?? null) : null,
    };
  }

  seedTurn(
    conversationId: string,
    at: number,
    context: ContextUse | null,
    state: Turn['state'] = 'completed',
  ): string {
    const turn: Turn = {
      id: newId('turn'),
      conversationId,
      state,
      stopReason: state === 'completed' ? 'end_turn' : null,
      usage: context ? this.usageFor(conversationId, context) : null,
      error: null,
      startedAt: at,
      endedAt: state === 'completed' ? at + 30_000 : null,
    };
    this.turns.get(conversationId)?.push(turn);
    return turn.id;
  }

  seedItem(
    conversationId: string,
    turnId: string,
    at: number,
    body: DistributiveOmit<Item, 'id' | 'conversationId' | 'turnId' | 'seq' | 'createdAt'>,
  ): Item {
    const item = {
      ...body,
      id: newId('item'),
      conversationId,
      turnId,
      seq: this.nextSeq(conversationId),
      createdAt: at,
    };
    this.items.get(conversationId)?.push(item);
    return item;
  }

  seedTool(conversationId: string, turnId: string, at: number, spec: ToolSpec): ToolCallItem {
    return this.seedItem(conversationId, turnId, at, {
      type: 'tool-call',
      toolCallId: newId('tool'),
      ...spec,
    }) as ToolCallItem;
  }

  /** A turn that waits for the person, answered through `approvals.respond`. */
  seedWaiting(conversationId: string, turnId: string, pendingTool: ToolCallItem, at: number): void {
    const turn = this.turns.get(conversationId)?.find((t) => t.id === turnId);
    if (!turn) return;
    const run: RunningTurn = { turn, timers: new Set(), approval: null, onApproval: null };
    this.running.set(conversationId, run);
    void this.#askApproval(run, pendingTool, at, true).then(async (allowed) => {
      if (allowed === null) return;
      if (!allowed) {
        if (
          await this.#stream(
            run,
            'Understood. I left the cache alone; the suite still passes without cleaning it.',
          )
        )
          this.finish(run, 'completed', null);
        return;
      }
      await this.#runTool(run, { ...pendingTool }, '');
      const suite = this.#addTool(
        run,
        tool({
          kind: 'execute',
          title: 'Run npm test',
          input: 'npm test',
          status: 'running',
          terminalOutput: '',
        }),
      );
      await this.#runTool(run, suite, testRunOutput);
      if (
        await this.#stream(
          run,
          'Cache cleaned and the full suite passes: **412 tests**, no failures. Ready to merge.',
        )
      )
        this.finish(run, 'completed', null);
    });
  }

  bot(id: string): Bot {
    const bot = this.bots.get(id);
    if (!bot) throw new KozmoError('NOT_FOUND');
    return bot;
  }

  conversation(id: string): Conversation {
    const conversation = this.conversations.get(id);
    if (!conversation) throw new KozmoError('NOT_FOUND');
    return conversation;
  }

  computer(id: string): Computer {
    const computer = this.computers.get(id);
    if (!computer) throw new KozmoError('NOT_FOUND');
    return computer;
  }

  setComputer(computer: Computer): Computer {
    this.computers.set(computer.id, computer);
    this.emit('computer.changed', { computer });
    return computer;
  }

  /** True once the shared tools were installed (the first computer downloads them). */
  toolsReady = false;
  readonly #preparing = new Map<string, Promise<boolean>>();

  /**
   * Prepares and starts a computer the way the core does, with the same `computer.progress`
   * steps and wording: the first container computer downloads the base system and installs the
   * tools (about 1.5 GB, once); later ones only create their container. Resolves false when
   * `alive` turns false (the turn was stopped) or the computer was removed.
   */
  prepare(computerId: string, alive: () => boolean = () => true, start = true): Promise<boolean> {
    const existing = this.#preparing.get(computerId);
    if (existing) return existing;
    const promise = this.#prepare(computerId, alive, start).finally(() =>
      this.#preparing.delete(computerId),
    );
    this.#preparing.set(computerId, promise);
    return promise;
  }

  async #prepare(computerId: string, alive: () => boolean, start: boolean): Promise<boolean> {
    const pause = (ms: number): Promise<boolean> =>
      new Promise((resolve) =>
        setTimeout(() => resolve(alive() && this.computers.has(computerId)), ms),
      );
    const progress = (
      step: ComputerProgress['step'],
      label: string,
      fraction: number | null,
      done = false,
    ): void =>
      this.emit('computer.progress', { progress: { computerId, step, label, fraction, done } });
    const unit = Math.max(1, this.delay);
    const computer = this.computer(computerId);
    if (computer.kind === 'local') {
      this.setComputer({ ...computer, state: 'running', error: null });
      return true;
    }
    if (computer.state === 'missing' || computer.state === 'creating') {
      this.setComputer({ ...computer, state: 'creating', error: null });
      progress('engine', `Using ${this.engine.name ?? 'the container engine'}`, null);
      if (!(await pause(unit * 8))) return false;
      if (!this.toolsReady) {
        for (let i = 0; i <= 10; i++) {
          progress('image', 'Downloading the computer’s base system', i / 10);
          if (!(await pause(unit * 6))) return false;
        }
        progress('tools', 'Checking the bots’ tools', null);
        if (!(await pause(unit * 6))) return false;
        progress('tools', 'Installing the bots’ tools', 0);
        for (const [index, label] of mockToolSteps.entries()) {
          progress(
            'tools',
            `Installing the bots’ tools: ${label} (${index + 1} of ${mockToolSteps.length})`,
            index / mockToolSteps.length,
          );
          if (!(await pause(unit * 10))) return false;
        }
        progress('tools', 'The bots’ tools are ready', 1);
        this.toolsReady = true;
      }
      progress('home', 'Preparing the bot’s home', null);
      if (!(await pause(unit * 6))) return false;
      progress('container', 'Creating the computer', null);
      if (!(await pause(unit * 8))) return false;
      this.setComputer({ ...this.computer(computerId), state: 'stopped' });
      progress('container', 'The computer is ready', 1, true);
    }
    if (!start) return true;
    if (this.engine.state !== 'found') {
      const error = {
        code: 'ENGINE_MISSING' as const,
        message: this.engine.error?.message ?? new KozmoError('ENGINE_MISSING').message,
      };
      this.setComputer({ ...this.computer(computerId), state: 'error', error });
      return false;
    }
    this.setComputer({ ...this.computer(computerId), state: 'starting', error: null });
    progress('starting', 'Starting the computer', null);
    if (!(await pause(unit * 10))) return false;
    this.setComputer({ ...this.computer(computerId), state: 'running', error: null });
    progress('starting', 'The computer is running', 1, true);
    return true;
  }

  activity(botId: string): BotActivity {
    for (const [conversationId, run] of this.running) {
      if (this.conversations.get(conversationId)?.botId !== botId) continue;
      return { botId, state: run.approval ? 'waiting' : 'working', conversationId };
    }
    return { botId, state: 'idle', conversationId: null };
  }

  // --- Transcript changes, batched per frame like the core -------------------------------------

  #change(conversationId: string, change: ItemChange): void {
    let pending = this.#pending.get(conversationId);
    if (!pending) {
      pending = new Map();
      this.#pending.set(conversationId, pending);
      setTimeout(() => this.flush(conversationId), 16);
    }
    const id = change.op === 'upsert' ? change.item.id : change.itemId;
    const previous = pending.get(id);
    if (change.op === 'append' && previous?.op === 'append') {
      pending.set(id, { ...previous, text: previous.text + change.text });
    } else if (change.op === 'append' && previous?.op === 'upsert') {
      const item = previous.item;
      if ('text' in item)
        pending.set(id, { op: 'upsert', item: { ...item, text: item.text + change.text } as Item });
    } else {
      pending.set(id, change);
    }
  }

  flush(conversationId: string): void {
    const pending = this.#pending.get(conversationId);
    if (!pending) return;
    this.#pending.delete(conversationId);
    const changes = [...pending.values()].sort(
      (a, b) => (a.op === 'upsert' ? a.item.seq : a.seq) - (b.op === 'upsert' ? b.item.seq : b.seq),
    );
    this.emit('item.upsert', { conversationId, changes });
  }

  addItem(item: Item): void {
    this.items.get(item.conversationId)?.push(item);
    this.#change(item.conversationId, { op: 'upsert', item });
  }

  replaceItem(item: Item): void {
    const list = this.items.get(item.conversationId);
    if (!list) return;
    const index = list.findIndex((i) => i.id === item.id);
    if (index >= 0) list[index] = item;
    this.#change(item.conversationId, { op: 'upsert', item });
  }

  appendText<T extends BotMessageItem | ThoughtItem>(item: T, text: string): T {
    const next = { ...item, text: item.text + text };
    const list = this.items.get(item.conversationId);
    if (list) {
      const index = list.findIndex((i) => i.id === item.id);
      if (index >= 0) list[index] = next;
    }
    this.#change(item.conversationId, { op: 'append', itemId: item.id, seq: item.seq, text });
    return next;
  }

  nextSeq(conversationId: string): number {
    return this.items.get(conversationId)?.length ?? 0;
  }

  setTurn(conversationId: string, turn: Turn): void {
    this.flush(conversationId);
    const list = this.turns.get(conversationId) ?? [];
    const index = list.findIndex((t) => t.id === turn.id);
    if (index >= 0) list[index] = turn;
    else list.push(turn);
    this.turns.set(conversationId, list);
    this.emit('turn.changed', { turn });
  }

  // --- Simulated turns -------------------------------------------------------------------------

  send(
    conversationId: string,
    text: string,
  ): { turn: Turn; item: Extract<Item, { type: 'user-message' }> } {
    const conversation = this.conversation(conversationId);
    if (conversation.archivedAt !== null) throw new KozmoError('CONVERSATION_ARCHIVED');
    if (this.running.has(conversationId)) throw new KozmoError('TURN_IN_PROGRESS');
    const bot = this.bot(conversation.botId);
    const computer = this.computer(bot.computerId);
    const now = Date.now();
    const needsStart = computer.state !== 'running';
    const turn: Turn = {
      id: newId('turn'),
      conversationId,
      state: needsStart ? 'queued' : 'running',
      stopReason: null,
      usage: null,
      error: null,
      startedAt: now,
      endedAt: null,
    };
    const item = {
      id: newId('item'),
      conversationId,
      turnId: turn.id,
      seq: this.nextSeq(conversationId),
      createdAt: now,
      type: 'user-message' as const,
      text,
      author: null,
    };
    this.addItem(item);
    const run: RunningTurn = { turn, timers: new Set(), approval: null, onApproval: null };
    this.running.set(conversationId, run);
    this.setTurn(conversationId, turn);
    const isFirst = this.nextSeq(conversationId) === 1;
    const updated = {
      ...conversation,
      updatedAt: now,
      ...(isFirst && !conversation.titleIsCustom ? { title: text.slice(0, 60) } : {}),
    };
    this.conversations.set(conversationId, updated);
    this.emit('conversation.changed', { conversation: updated });
    this.emit('bot.activity', { activity: this.activity(conversation.botId) });
    void this.#begin(run, bot, text.toLowerCase());
    return { turn, item };
  }

  async #begin(run: RunningTurn, bot: Bot, text: string): Promise<void> {
    const conversationId = run.turn.conversationId;
    const connection = this.connections.get(bot.providerId);
    const provider = mockProviders.find((p) => p.id === bot.providerId);
    const computer = this.computer(bot.computerId);
    // Like the real agents: without a credential the agent refuses, unless it has free models
    // (OpenCode) or runs on this machine with its own sign-in.
    if (
      connection?.state !== 'connected' &&
      !provider?.worksWithoutSignIn &&
      computer.kind === 'container'
    ) {
      if (!(await this.#wait(run, this.delay * 4))) return;
      const message = `${provider?.name ?? 'The agent'} is not signed in. Connect it in Connections, with your subscription or an API key.`;
      this.addItem({
        ...this.#base(run),
        type: 'notice',
        level: 'error',
        code: 'NOT_SIGNED_IN',
        message,
      });
      this.finish(run, 'failed', { code: 'NOT_SIGNED_IN', message });
      return;
    }
    if (computer.state !== 'running') {
      if (!(await this.prepare(computer.id, () => this.running.get(conversationId) === run)))
        return;
      this.setTurn(conversationId, (run.turn = { ...run.turn, state: 'running' }));
    }
    await this.#script(run, text);
  }

  #base(run: RunningTurn) {
    const conversationId = run.turn.conversationId;
    return {
      id: newId('item'),
      conversationId,
      turnId: run.turn.id,
      seq: this.nextSeq(conversationId),
      createdAt: Date.now(),
    };
  }

  #wait(run: RunningTurn, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        run.timers.delete(timer);
        resolve(this.running.get(run.turn.conversationId) === run);
      }, ms);
      run.timers.add(timer);
    });
  }

  async #stream(
    run: RunningTurn,
    text: string,
    kind: 'bot-message' | 'thought' = 'bot-message',
    wordsPerChunk = 3,
  ): Promise<boolean> {
    let item: BotMessageItem | ThoughtItem =
      kind === 'bot-message'
        ? { ...this.#base(run), type: 'bot-message', text: '' }
        : { ...this.#base(run), type: 'thought', text: '' };
    this.addItem(item);
    const words = text.split(/(?<=\s)/);
    for (let i = 0; i < words.length; i += wordsPerChunk) {
      if (!(await this.#wait(run, this.delay))) return false;
      item = this.appendText(item, words.slice(i, i + wordsPerChunk).join(''));
    }
    return true;
  }

  #addTool(run: RunningTurn, spec: ToolSpec): ToolCallItem {
    const item: ToolCallItem = {
      ...this.#base(run),
      type: 'tool-call',
      toolCallId: newId('tool'),
      ...spec,
    };
    this.addItem(item);
    return item;
  }

  /** Runs a tool: running, its terminal output in pieces, then done. */
  async #runTool(
    run: RunningTurn,
    item: ToolCallItem,
    output: string,
    fail = false,
  ): Promise<boolean> {
    let current: ToolCallItem = {
      ...item,
      status: 'running',
      terminalOutput: item.kind === 'execute' ? '' : item.terminalOutput,
    };
    this.replaceItem(current);
    const lines = output.split(/(?<=\n)/);
    for (const line of lines) {
      if (!(await this.#wait(run, this.delay * 3))) return false;
      if (current.kind === 'execute') {
        current = { ...current, terminalOutput: (current.terminalOutput ?? '') + line };
        this.replaceItem(current);
      }
    }
    if (!(await this.#wait(run, this.delay * 2))) return false;
    this.replaceItem({ ...current, status: fail ? 'failed' : 'completed' });
    return true;
  }

  /** Resolves true when allowed, false when denied, null when the turn ended. */
  async #askApproval(
    run: RunningTurn,
    pendingTool: ToolCallItem,
    at = Date.now(),
    seeded = false,
  ): Promise<boolean | null> {
    const conversationId = run.turn.conversationId;
    const approvalId = newId('approval');
    const body = {
      type: 'approval-request' as const,
      approvalId,
      toolCallId: pendingTool.toolCallId,
      title: pendingTool.input ?? pendingTool.title,
      toolKind: pendingTool.kind,
      options: [
        { id: 'allow', label: 'Allow once', kind: 'allow-once' as const },
        { id: 'always', label: 'Always allow', kind: 'allow-always' as const },
        { id: 'deny', label: 'Deny', kind: 'deny-once' as const },
      ],
      state: 'pending' as const,
      chosenOptionId: null,
    };
    const approvalItem: ApprovalRequestItem = seeded
      ? (this.seedItem(conversationId, run.turn.id, at, body) as ApprovalRequestItem)
      : { ...this.#base(run), ...body };
    if (!seeded) this.addItem(approvalItem);
    const botId = this.conversation(conversationId).botId;
    run.approval = {
      id: approvalId,
      conversationId,
      botId,
      turnId: run.turn.id,
      itemId: approvalItem.id,
      toolCallId: pendingTool.toolCallId,
      title: approvalItem.title,
      toolKind: pendingTool.kind,
      options: approvalItem.options,
      state: 'pending',
      chosenOptionId: null,
      createdAt: at,
      decidedAt: null,
    };
    if (!seeded) {
      this.setTurn(conversationId, (run.turn = { ...run.turn, state: 'waiting-approval' }));
      this.emit('bot.activity', { activity: this.activity(botId) });
    }
    const choice = await new Promise<string | null>((resolve) => {
      run.onApproval = resolve;
    });
    this.replaceItem({
      ...approvalItem,
      state: choice === null ? 'cancelled' : 'answered',
      chosenOptionId: choice,
    });
    run.approval = null;
    run.onApproval = null;
    this.emit('bot.activity', { activity: this.activity(botId) });
    if (choice === null) return null;
    this.setTurn(conversationId, (run.turn = { ...run.turn, state: 'running' }));
    if (choice === 'deny') this.replaceItem({ ...pendingTool, status: 'failed' });
    return choice !== 'deny';
  }

  async #script(run: RunningTurn, text: string): Promise<void> {
    const ok = (value: boolean): boolean => value;
    if (text.includes('error') || text.includes('crash')) {
      if (!(await this.#stream(run, 'Let me look at that. '))) return;
      if (!(await this.#wait(run, this.delay * 6))) return;
      const code = text.includes('crash') ? 'AGENT_CRASHED' : 'AGENT_ERROR';
      this.addItem({
        ...this.#base(run),
        type: 'notice',
        level: 'error',
        code,
        message: new KozmoError(code).message,
      });
      this.finish(run, 'failed', new KozmoError(code).toUserError());
      return;
    }
    if (text.includes('think')) {
      if (
        !(await this.#stream(
          run,
          'The question is really about trade-offs. Speed matters less than predictability here, so the safer option wins unless the person said otherwise. ',
          'thought',
        ))
      )
        return;
    }
    if (text.includes('notice')) {
      this.addItem({
        ...this.#base(run),
        type: 'notice',
        level: 'warning',
        code: null,
        message:
          'The agent switched to a smaller model for this answer because the larger one was busy.',
      });
    }
    if (text.includes('plan')) {
      let plan: PlanItem = {
        ...this.#base(run),
        type: 'plan',
        entries: planEntries.map((e) => ({ ...e, status: 'pending' as const })),
      };
      this.addItem(plan);
      for (let step = 0; step < plan.entries.length; step++) {
        plan = {
          ...plan,
          entries: plan.entries.map((e, i) => ({
            ...e,
            status: i < step ? 'completed' : i === step ? 'in-progress' : 'pending',
          })),
        };
        this.replaceItem(plan);
        const read = this.#addTool(
          run,
          tool({
            kind: step % 2 ? 'execute' : 'read',
            title: step % 2 ? 'Run npm test' : 'Read src/storage/queue.ts',
            input: step % 2 ? 'npm test' : 'src/storage/queue.ts',
            status: 'pending',
          }),
        );
        if (!ok(await this.#runTool(run, read, step % 2 ? '12 passed\n' : ''))) return;
      }
      this.replaceItem({
        ...plan,
        entries: plan.entries.map((e) => ({ ...e, status: 'completed' as const })),
      });
    }
    if (text.includes('permission') || text.includes('approve')) {
      const pending = this.#addTool(
        run,
        tool({
          kind: 'execute',
          title: 'Run rm -rf build',
          input: 'rm -rf build',
          status: 'pending',
        }),
      );
      const allowed = await this.#askApproval(run, pending);
      if (allowed === null) return;
      if (!allowed) {
        if (await this.#stream(run, 'Understood, I did not run it.'))
          this.finish(run, 'completed', null);
        return;
      }
      if (!(await this.#runTool(run, pending, 'removed build/\n'))) return;
      if (
        await this.#stream(run, 'Done: the build folder is gone, and the next build starts clean.')
      )
        this.finish(run, 'completed', null);
      return;
    }
    if (text.includes('tools')) {
      const steps: [ToolSpec, string, boolean][] = [
        [
          tool({
            kind: 'read',
            title: 'Read src/storage/queue.ts',
            input: 'src/storage/queue.ts',
            status: 'pending',
          }),
          '',
          false,
        ],
        [
          tool({
            kind: 'search',
            title: 'Search for “flush(” in src',
            input: 'flush(',
            status: 'pending',
            output: 'src/storage/queue.ts:17\nsrc/agents/batcher.ts:58',
          }),
          '',
          false,
        ],
        [
          tool({
            kind: 'edit',
            title: 'Edit src/storage/queue.ts',
            input: 'src/storage/queue.ts',
            status: 'pending',
            diffs: [storageDiff],
          }),
          '',
          false,
        ],
        [
          tool({
            kind: 'edit',
            title: 'Create tests/queue.test.ts',
            input: 'tests/queue.test.ts',
            status: 'pending',
            diffs: [testDiff],
          }),
          '',
          false,
        ],
        [
          tool({ kind: 'execute', title: 'Run npm test', input: 'npm test', status: 'pending' }),
          testRunOutput,
          false,
        ],
        [
          tool({ kind: 'delete', title: 'Delete old.log', input: 'old.log', status: 'pending' }),
          '',
          false,
        ],
        [
          tool({
            kind: 'fetch',
            title: 'Fetch example.com/status',
            input: 'https://example.com/status',
            status: 'pending',
            output: 'Network unreachable',
          }),
          '',
          true,
        ],
      ];
      for (const [spec, output, fail] of steps) {
        const item = this.#addTool(run, spec);
        if (!(await this.#runTool(run, item, output, fail))) return;
      }
      if (await this.#stream(run, flakyFixReply)) this.finish(run, 'completed', null);
      return;
    }
    const reply = text.includes('long')
      ? longReply()
      : text.includes('pricing')
        ? pricingReply
        : genericReply(text);
    if (text.includes('slow')) {
      const words = reply
        .split(/(?<=\s)/)
        .slice(0, 80)
        .join('');
      if (!(await this.#stream(run, words, 'bot-message', 1))) return;
    } else if (!(await this.#stream(run, reply))) return;
    this.finish(run, 'completed', null);
  }

  finish(
    run: RunningTurn,
    state: 'completed' | 'cancelled' | 'failed',
    error: Turn['error'],
  ): void {
    const conversationId = run.turn.conversationId;
    if (this.running.get(conversationId) !== run) return;
    for (const timer of run.timers) clearTimeout(timer);
    this.running.delete(conversationId);
    if (run.onApproval) run.onApproval(null);
    // Anything still running is closed.
    for (const item of this.items.get(conversationId) ?? []) {
      if (
        item.type === 'tool-call' &&
        item.turnId === run.turn.id &&
        (item.status === 'running' || item.status === 'pending')
      )
        this.replaceItem({ ...item, status: 'failed' });
    }
    const now = Date.now();
    const used = (this.items.get(conversationId)?.length ?? 0) * 900 + 3200;
    this.setTurn(conversationId, {
      ...run.turn,
      state,
      stopReason:
        state === 'completed' ? 'end_turn' : state === 'cancelled' ? 'cancelled' : 'error',
      usage: this.usageFor(conversationId, {
        contextUsed: Math.min(used, 200_000),
        contextSize: 200_000,
        costAmount: state === 'completed' ? Math.round(used / 1000) / 100 : null,
        costCurrency: 'USD',
      }),
      error,
      endedAt: now,
    });
    const conversation = this.conversations.get(conversationId);
    if (conversation) {
      const updated = { ...conversation, updatedAt: now };
      this.conversations.set(conversationId, updated);
      this.emit('conversation.changed', { conversation: updated });
      this.emit('bot.activity', { activity: this.activity(conversation.botId) });
    }
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function seedFiles(home: string, at: number, empty = false): Map<string, MockFile> {
  const base = home === '/' ? '' : home;
  const file = (content: string, ago = 0): MockFile => ({
    kind: 'file',
    content,
    encoding: 'text',
    modifiedAt: at + ago,
  });
  // An erased computer starts again with only the memory file its agent creates.
  if (empty)
    return new Map([[`${base}/MEMORY.md`, file('# Memory\n\nNotes I keep for myself.\n')]]);
  const map = new Map<string, MockFile>([
    [`${base}/MEMORY.md`, file(memoryText, HOUR)],
    [
      `${base}/notes/weekly/2026-w46.md`,
      file('# Week 46\n\n- Pricing review done\n- Northwind raised prices by 20%\n'),
    ],
    [
      `${base}/notes/ideas.txt`,
      file('Compare annual discounts next.\nAsk about the enterprise tier.\n'),
    ],
    [
      `${base}/projects/site/package.json`,
      file(
        '{\n  "name": "site",\n  "private": true,\n  "scripts": {\n    "build": "vite build",\n    "test": "vitest run"\n  }\n}\n',
      ),
    ],
    [
      `${base}/projects/site/README.md`,
      file('# Site\n\nThe marketing site. Run `npm run build` to build it.\n'),
    ],
    [
      `${base}/projects/site/src/app.ts`,
      file(
        "import { render } from './render';\n\nexport function start(root: HTMLElement): void {\n  // Mount the page once the fonts are ready.\n  void document.fonts.ready.then(() => render(root));\n}\n",
      ),
    ],
    [
      `${base}/projects/site/src/render.ts`,
      file(
        "export function render(root: HTMLElement): void {\n  root.textContent = 'Hello from Kozmo';\n}\n",
      ),
    ],
    [
      `${base}/projects/site/public/hero.png`,
      { kind: 'file', content: samplePngBase64, encoding: 'base64', modifiedAt: at },
    ],
    [
      `${base}/projects/site/public/logo.svg`,
      file(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="38" cy="36" r="20" fill="#3f6bff"/><path d="M4 6 L30 24 L22 30 Z" fill="#3f6bff"/></svg>\n',
      ),
    ],
    [
      `${base}/reports/pricing.csv`,
      file(
        'product,plan,price,change\nNorthwind,team,24,+20%\nTailspin,team,19,0%\nFabrikam,team,29,+16%\n',
      ),
    ],
    [
      `${base}/scripts/pricing.py`,
      file(
        'import csv\nimport sys\n\n\ndef main() -> int:\n    rows = fetch_all()\n    with open(sys.argv[-1], "w", newline="") as out:\n        csv.writer(out).writerows(rows)\n    return 0\n\n\nif __name__ == "__main__":\n    raise SystemExit(main())\n',
      ),
    ],
    [
      `${base}/build.tar.gz`,
      {
        kind: 'file',
        content: 'H4sIAAAAAAAAA+3BMQEAAADCoPVPbQwfoAAAAAAAAAAAAAAAAAAAAIC3AYbSVKsAKAAA',
        encoding: 'base64',
        modifiedAt: at,
      },
    ],
  ]);
  return map;
}

function fileEntries(files: Map<string, MockFile>, directory: string): FileEntry[] {
  const prefix = directory === '/' ? '/' : directory.endsWith('/') ? directory : `${directory}/`;
  const entries = new Map<string, FileEntry>();
  for (const [filePath, file] of files) {
    if (!filePath.startsWith(prefix)) continue;
    const rest = filePath.slice(prefix.length);
    const [name, ...deeper] = rest.split('/');
    if (!name) continue;
    const isDirectory = deeper.length > 0 || file.kind === 'directory';
    const existing = entries.get(name);
    entries.set(name, {
      name,
      path: `${prefix}${name}`,
      type: isDirectory ? 'directory' : 'file',
      sizeBytes: isDirectory
        ? 0
        : file.encoding === 'base64'
          ? Math.floor((file.content.length * 3) / 4)
          : file.content.length,
      modifiedAt: Math.max(existing?.modifiedAt ?? 0, file.modifiedAt),
    });
  }
  return [...entries.values()].sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1,
  );
}

const ansi = {
  reset: '\u001b[0m',
  blue: '\u001b[38;5;75m',
  cyan: '\u001b[38;5;110m',
  green: '\u001b[32m',
  dim: '\u001b[2m',
  bold: '\u001b[1m',
  red: '\u001b[31m',
};

interface SignInScript {
  output: string[];
  link: string | null;
  code: string | null;
  /**
   * - `by-itself`: finishes once the person approved in the browser (simulated after a while);
   * - `after-code`: waits for a code pasted into the terminal (Claude Code);
   * - `after-choice`: asks which account first, then shows a device link (menus);
   * - `never`: waits until cancelled.
   */
  finish: 'by-itself' | 'after-code' | 'after-choice' | 'never';
}

/** What each provider's own sign-in program prints, as observed in `docs/providers.md`. */
const signInScripts: Partial<Record<string, SignInScript>> = {
  claude: {
    output: [
      `${ansi.bold}Claude Code${ansi.reset} – long-lived token\r\n\r\n`,
      `Browser didn't open? Use the url below to sign in:\r\n\r\n${ansi.blue}https://claude.com/cai/oauth/authorize?code=true&client_id=kozmo-mock&response_type=code&scope=user%3Ainference${ansi.reset}\r\n\r\n`,
      'Paste code here if prompted > ',
    ],
    link: 'https://claude.com/cai/oauth/authorize?code=true&client_id=kozmo-mock&response_type=code&scope=user%3Ainference',
    code: null,
    finish: 'after-code',
  },
  codex: {
    output: [
      'Welcome to Codex\r\n\r\nFollow these steps to sign in with ChatGPT using device code authorization:\r\n\r\n',
      `1. Open this link in your browser and sign in to your account\r\n   ${ansi.blue}https://auth.openai.com/codex/device${ansi.reset}\r\n\r\n`,
      `2. Enter this one-time code ${ansi.dim}(expires in 15 minutes)${ansi.reset}\r\n   ${ansi.bold}KZMO-48213${ansi.reset}\r\n\r\n`,
    ],
    link: 'https://auth.openai.com/codex/device',
    code: 'KZMO-48213',
    finish: 'by-itself',
  },
  opencode: {
    output: [
      `${ansi.bold}┌  Add credential${ansi.reset}\r\n│\r\n`,
      '◆  Select provider\r\n│  ● OpenAI (ChatGPT Plus/Pro)\r\n│  ○ GitHub Copilot\r\n│  ○ OpenCode Zen\r\n└\r\n',
    ],
    link: null,
    code: null,
    finish: 'after-choice',
  },
  pi: {
    output: [
      'Which account do you want to use?\r\n  1) Claude subscription\r\n  2) ChatGPT plan\r\n  3) GitHub Copilot\r\n\r\nChoose 1, 2 or 3: ',
    ],
    link: null,
    code: null,
    finish: 'after-choice',
  },
  gemini: {
    output: [
      'How would you like to authenticate for this project?\r\n  ● Login with Google\r\n\r\n',
      `Please visit the following URL to authorize the application:\r\n\r\n${ansi.blue}https://accounts.google.com/o/oauth2/v2/auth?client_id=kozmo-mock&scope=openid${ansi.reset}\r\n\r\n`,
      'Enter the authorization code: ',
    ],
    link: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=kozmo-mock&scope=openid',
    code: null,
    finish: 'never',
  },
};

/** Token use of every seeded and simulated turn, summed as the core does. */
function mockUsageSummary(m: MockBackend, days: number | null): UsageSummary {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const since = days === null ? null : start.getTime() - (days - 1) * 86_400_000;
  const totals = (): TokenTotals => ({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    turns: 0,
    unreportedTurns: 0,
    estimatedCost: 0,
    unpricedTokens: 0,
  });
  const total = totals();
  const bots = new Map<string, TokenTotals>();
  const models = new Map<
    string,
    TokenTotals & { providerId: string | null; model: string | null }
  >();
  const days_ = new Map<string, TokenTotals>();
  const count = (t: TokenTotals, usage: Turn['usage']): void => {
    t.turns += 1;
    if (!usage || usage.inputTokens === null) {
      t.unreportedTurns += 1;
      return;
    }
    const price = usage.model ? m.prices[usage.model] : undefined;
    const tokens = [
      usage.inputTokens,
      usage.outputTokens ?? 0,
      usage.cacheReadTokens ?? 0,
      usage.cacheWriteTokens ?? 0,
    ] as const;
    t.inputTokens += tokens[0];
    t.outputTokens += tokens[1];
    t.cacheReadTokens += tokens[2];
    t.cacheWriteTokens += tokens[3];
    if (price)
      t.estimatedCost +=
        (tokens[0] * price.input +
          tokens[1] * price.output +
          tokens[2] * price.cacheRead +
          tokens[3] * price.cacheWrite) /
        1e6;
    else t.unpricedTokens += tokens[0] + tokens[1] + tokens[2] + tokens[3];
  };
  for (const [conversationId, turns] of m.turns) {
    const botId = m.conversations.get(conversationId)?.botId;
    if (!botId) continue;
    for (const turn of turns) {
      if (since !== null && turn.startedAt < since) continue;
      count(total, turn.usage);
      let bot = bots.get(botId);
      if (!bot) bots.set(botId, (bot = totals()));
      count(bot, turn.usage);
      const date = new Date(turn.startedAt);
      const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      let ofDay = days_.get(day);
      if (!ofDay) days_.set(day, (ofDay = totals()));
      count(ofDay, turn.usage);
      const key = `${turn.usage?.providerId ?? ''}/${turn.usage?.model ?? ''}`;
      let model = models.get(key);
      if (!model)
        models.set(
          key,
          (model = {
            ...totals(),
            providerId: turn.usage?.providerId ?? null,
            model: turn.usage?.model ?? null,
          }),
        );
      count(model, turn.usage);
    }
  }
  const spent = (t: TokenTotals): number =>
    t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;
  return {
    since,
    total,
    byBot: [...bots].map(([botId, t]) => ({ ...t, botId })).sort((a, b) => spent(b) - spent(a)),
    byModel: [...models.values()]
      .map((t) => ({ ...t, priced: t.model !== null && m.prices[t.model] !== undefined }))
      .sort((a, b) => spent(b) - spent(a)),
    byDay: [...days_].map(([day, t]) => ({ ...t, day })).sort((a, b) => a.day.localeCompare(b.day)),
  };
}

function mockPrices(m: MockBackend): ModelPrice[] {
  const seen = new Set<string>();
  for (const turns of m.turns.values())
    for (const turn of turns) if (turn.usage?.model) seen.add(turn.usage.model);
  return [...new Set([...seen, ...Object.keys(m.prices)])].sort().map((model) => {
    const price = m.prices[model] ?? null;
    return {
      model,
      price,
      origin: price === null ? 'unknown' : m.customPrices.has(model) ? 'custom' : 'built-in',
      source: price !== null && !m.customPrices.has(model) ? 'Sample price list' : null,
    };
  });
}

function mockHandlers(m: MockBackend): CallHandlers<void> {
  const signIns = new Map<
    string,
    { session: SignInSession; script: SignInScript; typed: string }
  >();
  const connected = (providerId: string, method: Connection['method']): Connection => ({
    providerId,
    state: 'connected',
    method,
    detail: null,
    error: null,
    checkedAt: Date.now(),
    verified: false,
    verifiedAt: null,
  });
  const finishSignIn = (
    signInId: string,
    state: 'succeeded' | 'failed' | 'cancelled',
    reason: string | null,
  ): void => {
    const live = signIns.get(signInId);
    if (live?.session.state !== 'running') return;
    live.session = {
      ...live.session,
      state,
      error:
        state === 'failed'
          ? { code: 'NOT_SIGNED_IN', message: reason ?? 'The sign-in did not finish.' }
          : null,
    };
    if (state === 'succeeded')
      m.emit('signIn.output', { signInId, data: `\r\n${ansi.green}Signed in.${ansi.reset}\r\n` });
    m.emit('signIn.changed', { session: live.session });
    if (state === 'succeeded') setConnection(connected(live.session.providerId, 'subscription'));
  };
  const terminals = new Map<string, MockTerminal>();
  let cpu = 3;
  const updateBot = (bot: Bot): Bot => {
    m.bots.set(bot.id, bot);
    m.emit('bot.changed', { bot });
    return bot;
  };
  const updateConversation = (conversation: Conversation): Conversation => {
    m.conversations.set(conversation.id, conversation);
    m.emit('conversation.changed', { conversation });
    return conversation;
  };
  const files = (computerId: string): Map<string, MockFile> => {
    m.computer(computerId);
    let map = m.files.get(computerId);
    if (!map) {
      map = new Map();
      m.files.set(computerId, map);
    }
    return map;
  };
  const requireRunning = (computerId: string): void => {
    const computer = m.computer(computerId);
    if (computer.kind === 'container' && computer.state !== 'running')
      throw new KozmoError('COMPUTER_UNAVAILABLE');
  };
  const connection = (providerId: string): Connection => {
    const value = m.connections.get(providerId);
    if (!value) throw new KozmoError('NOT_FOUND');
    return value;
  };
  const setConnection = (value: Connection): Connection => {
    m.connections.set(value.providerId, value);
    m.emit('connection.changed', { connection: value });
    return value;
  };
  const later = (ms: number, fn: () => void): void => {
    setTimeout(fn, ms);
  };
  /** Starts preparing and starting a computer; returns its state right away. */
  const startComputer = (computerId: string): Computer => {
    void m.prepare(computerId);
    return m.computer(computerId);
  };
  const closeTerminals = (computerId: string): void => {
    for (const terminal of [...terminals.values()]) {
      if (terminal.computerId !== computerId) continue;
      terminals.delete(terminal.id);
      m.emit('terminal.exit', { terminalId: terminal.id, exitCode: 137 });
    }
  };
  const write = (terminal: MockTerminal, data: string): void => {
    m.emit('terminal.data', { terminalId: terminal.id, data });
  };
  const runLine = (terminal: MockTerminal, line: string): void => {
    const [command = '', ...args] = line.trim().split(/\s+/);
    const fs = files(terminal.computerId);
    const computer = m.computer(terminal.computerId);
    const home = computer.homePath;
    const resolve = (path: string | undefined): string => {
      if (!path || path === '~') return home;
      if (path.startsWith('~/')) return `${home === '/' ? '' : home}/${path.slice(2)}`;
      if (path.startsWith('/')) return path;
      return `${terminal.cwd === '/' ? '' : terminal.cwd}/${path}`;
    };
    const out = (text: string): void => write(terminal, text.replace(/\n/g, '\r\n'));
    switch (command) {
      case '':
        break;
      case 'help':
        out(`${shellHelp.join('\n')}\n`);
        break;
      case 'pwd':
        out(`${terminal.cwd}\n`);
        break;
      case 'whoami':
        out(`${computer.kind === 'container' ? 'root' : 'you'}\n`);
        break;
      case 'uname':
        out(`${computer.kind === 'container' ? 'Linux kozmo 6.12.0 x86_64 GNU/Linux' : 'Linux'}\n`);
        break;
      case 'date':
        out(`${new Date().toString()}\n`);
        break;
      case 'echo':
        out(`${args.join(' ')}\n`);
        break;
      case 'clear':
        write(terminal, '\u001b[2J\u001b[H');
        break;
      case 'node':
        out('v24.11.0\n');
        break;
      case 'npm':
        out(
          args[0] === 'test' ? testRunOutput : `npm ${args.join(' ')}: simulated, nothing to do.\n`,
        );
        break;
      case 'ls': {
        const target = resolve(args.find((a) => !a.startsWith('-')));
        const entries = fileEntries(fs, target);
        out(
          entries.length === 0
            ? ''
            : `${entries.map((e) => (e.type === 'directory' ? `${ansi.blue}${e.name}/${ansi.reset}` : e.name)).join('  ')}\n`,
        );
        break;
      }
      case 'cd': {
        const target = resolve(args[0]).replace(/\/+$/, '') || '/';
        if (
          target === '/' ||
          fileEntries(fs, target).length > 0 ||
          [...fs.keys()].some((k) => k.startsWith(`${target}/`))
        )
          terminal.cwd = target;
        else out(`cd: ${args[0] ?? ''}: No such directory\n`);
        break;
      }
      case 'cat': {
        const file = fs.get(resolve(args[0]));
        if (!file || file.kind !== 'file') out(`cat: ${args[0] ?? ''}: No such file\n`);
        else out(file.encoding === 'text' ? file.content : '(binary file)\n');
        break;
      }
      case 'exit':
        terminals.delete(terminal.id);
        m.emit('terminal.exit', { terminalId: terminal.id, exitCode: 0 });
        return;
      default:
        out(
          `${ansi.red}${command}: command not found${ansi.reset} ${ansi.dim}(type help)${ansi.reset}\n`,
        );
    }
    write(terminal, terminal.prompt());
  };

  return {
    'app.info': () => ({
      name: 'Kozmo',
      secretStorage: 'keychain',
      version: '0.1.0',
      platform: 'linux',
      arch: 'x64',
      electronVersion: '45.4.1',
      chromeVersion: '142.0',
      isDevelopment: true,
      startupError: null,
    }),
    'app.openExternal': ({ url }) => {
      if (!/^(https?:\/\/[^/]|mailto:)/.test(url)) throw new KozmoError('UNSAFE_URL');
      window.open(url, '_blank', 'noopener,noreferrer');
      return null;
    },
    'app.quit': () => null,
    'firstRun.get': () => m.firstRun,
    'firstRun.setStep': ({ step, state }) => {
      const steps = { ...m.firstRun.steps, [step]: state };
      m.firstRun = { steps, completed: Object.values(steps).every((s) => s !== 'pending') };
      m.emit('firstRun.changed', { state: m.firstRun });
      return m.firstRun;
    },
    'window.getState': () => ({ maximized: false, fullScreen: false, focused: true }),
    'window.minimize': () => null,
    'window.toggleMaximize': () => null,
    'window.close': () => null,
    'settings.get': () => m.settings,
    'settings.update': (patch) => {
      const next = { ...m.settings };
      for (const [key, value] of Object.entries(patch))
        if (value !== undefined) Object.assign(next, { [key]: value });
      m.settings = next;
      m.emit('settings.changed', { settings: next });
      return next;
    },
    'computers.desktop.status': ({ computerId }) =>
      m.desktops.get(computerId) ?? {
        computerId,
        state: m.computers.get(computerId)?.kind === 'local' ? 'unavailable' : 'off',
        step: null,
        error: null,
      },
    'computers.desktop.start': ({ computerId }) => {
      const set = (state: DesktopStatus['state'], step: string | null): DesktopStatus => {
        const status: DesktopStatus = { computerId, state, step, error: null };
        m.desktops.set(computerId, status);
        m.emit('desktop.changed', { status });
        return status;
      };
      later(1500, () => set('starting', 'Starting the desktop'));
      later(2500, () => set('running', null));
      return set(
        'installing',
        'Installing the desktop and a browser (a few minutes, about 700 MB)',
      );
    },
    'computers.desktop.stop': ({ computerId }) => {
      const status: DesktopStatus = { computerId, state: 'off', step: null, error: null };
      m.desktops.set(computerId, status);
      m.emit('desktop.changed', { status });
      return status;
    },
    // The simulated core has no screen to show: the picture is reported lost.
    'computers.desktop.connect': () => {
      throw new KozmoError('NOT_AVAILABLE_YET', 'The simulated core has no screen to show.');
    },
    'computers.desktop.send': () => null,
    'computers.desktop.disconnect': () => null,
    'bots.setChief': ({ botId }) => {
      m.settings = { ...m.settings, chiefBotId: botId };
      m.emit('settings.changed', { settings: m.settings });
      return m.settings;
    },
    'routines.list': ({ botId }) =>
      [...m.routines.values()].filter((r) => botId === null || r.botId === botId),
    'routines.create': (input) => {
      const routine: Routine = {
        id: newId('routine'),
        ...input,
        conversationId: null,
        createdByBotId: null,
        createdAt: Date.now(),
        lastRunAt: null,
        lastStatus: null,
        nextRunAt: input.enabled ? Date.now() + 3_600_000 : null,
      };
      m.routines.set(routine.id, routine);
      m.emit('routine.changed', { routine });
      return routine;
    },
    'routines.update': ({ routineId, patch }) => {
      const current = m.routines.get(routineId);
      if (!current) throw new KozmoError('NOT_FOUND');
      const routine: Routine = { ...current };
      if (patch.name !== undefined) routine.name = patch.name;
      if (patch.prompt !== undefined) routine.prompt = patch.prompt;
      if (patch.schedule !== undefined) routine.schedule = patch.schedule;
      if (patch.enabled !== undefined) {
        routine.enabled = patch.enabled;
        routine.nextRunAt = patch.enabled ? Date.now() + 3_600_000 : null;
      }
      m.routines.set(routineId, routine);
      m.emit('routine.changed', { routine });
      return routine;
    },
    'routines.delete': ({ routineId }) => {
      m.routines.delete(routineId);
      m.emit('routine.removed', { routineId });
      return null;
    },
    'routines.run': ({ routineId }) => {
      const current = m.routines.get(routineId);
      if (!current) throw new KozmoError('NOT_FOUND');
      const routine: Routine = { ...current, lastRunAt: Date.now(), lastStatus: 'running' };
      m.routines.set(routineId, routine);
      m.emit('routine.changed', { routine });
      later(2500, () => {
        const done: Routine = { ...routine, lastStatus: 'completed' };
        if (m.routines.has(routineId)) {
          m.routines.set(routineId, done);
          m.emit('routine.changed', { routine: done });
        }
      });
      return routine;
    },
    'usage.summary': ({ days }) => mockUsageSummary(m, days),
    'usage.prices': () => mockPrices(m),
    'usage.setPrice': ({ model, price }) => {
      if (price === null) {
        m.customPrices.delete(model);
        const original = mockBuiltInPrices[model];
        if (original) m.prices[model] = original;
        else m.prices = Object.fromEntries(Object.entries(m.prices).filter(([k]) => k !== model));
      } else {
        m.customPrices.add(model);
        m.prices[model] = price;
      }
      return mockPrices(m);
    },
    'system.copyText': async ({ text }) => {
      await navigator.clipboard.writeText(text);
      return null;
    },
    'system.pickFolder': () => ({
      folderToken: newId('folder'),
      path: '/home/you/Projects/example',
    }),
    'providers.list': () => mockProviders,
    'providers.models': ({ providerId }) => {
      const provider = mockProviders.find((p) => p.id === providerId);
      if (!provider) throw new KozmoError('NOT_FOUND');
      return provider.models;
    },
    'connections.list': () => mockProviders.map((p) => connection(p.id)),
    'connections.check': ({ providerId }) => {
      const current = connection(providerId);
      setConnection({ ...current, state: 'checking' });
      return new Promise((resolve) =>
        later(700, () => resolve(setConnection({ ...current, checkedAt: Date.now() }))),
      );
    },
    'connections.setApiKey': ({ providerId, apiKey }) => {
      if (apiKey.length < 8)
        throw new KozmoError(
          'VALIDATION',
          'That key looks too short. Check that you pasted all of it.',
        );
      return setConnection(connected(providerId, 'api-key'));
    },
    'connections.setSubscriptionToken': ({ providerId, token }) => {
      const provider = mockProviders.find((p) => p.id === providerId);
      if (!provider) throw new KozmoError('NOT_FOUND');
      if (
        !provider.connectionMethods.some((c) => c.method === 'subscription' && c.acceptsPastedToken)
      )
        throw new KozmoError('VALIDATION', `${provider.name} does not sign in with a token.`);
      if (!/^sk-ant-oat01-[A-Za-z0-9_-]{40,}$/.test(token))
        throw new KozmoError('VALIDATION', `That does not look like a ${provider.name} token.`);
      return setConnection(connected(providerId, 'subscription'));
    },
    'connections.disconnect': ({ providerId }) =>
      setConnection({
        ...connection(providerId),
        state: 'disconnected',
        method: null,
        detail: null,
        error: null,
        checkedAt: Date.now(),
        verified: false,
        verifiedAt: null,
      }),
    'connections.signIn.start': ({ providerId, method }) => {
      const provider = mockProviders.find((p) => p.id === providerId);
      if (!provider) throw new KozmoError('NOT_FOUND');
      const spec = provider.connectionMethods.find((c) => c.method === 'subscription');
      if (method !== 'subscription' || !spec)
        throw new KozmoError('VALIDATION', `${provider.name} does not offer this way to sign in.`);
      if (m.engine.state !== 'found')
        throw new KozmoError(
          'ENGINE_MISSING',
          'Signing in with a subscription needs the container engine. Use an API key, or start the engine.',
        );
      const script = signInScripts[providerId] ?? signInScripts['codex'];
      if (!script) throw new KozmoError('NOT_FOUND');
      const session: SignInSession = {
        id: newId('signin'),
        providerId,
        method,
        state: 'running',
        error: null,
        link: null,
        userCode: null,
        instructions: spec.instructions,
        guide: spec.guide ?? 'terminal',
      };
      signIns.set(session.id, { session, script, typed: '' });
      const say = (ms: number, data: string): void =>
        later(ms, () => {
          if (signIns.get(session.id)?.session.state === 'running')
            m.emit('signIn.output', { signInId: session.id, data });
        });
      say(100, 'Preparing a sign-in computer…\r\n');
      say(400, 'The bots’ tools are ready\r\n');
      let at = 700;
      for (const line of script.output) say((at += 300), line);
      later(at + 50, () => {
        const live = signIns.get(session.id);
        if (live?.session.state !== 'running') return;
        live.session = { ...live.session, link: script.link, userCode: script.code };
        m.emit('signIn.changed', { session: live.session });
        if (script.finish === 'by-itself')
          later(6000, () => finishSignIn(session.id, 'succeeded', null));
      });
      return session;
    },
    'connections.signIn.input': ({ signInId, data }) => {
      const live = signIns.get(signInId);
      if (!live) throw new KozmoError('NOT_FOUND');
      if (live.session.state !== 'running') return null;
      // Echo like a TTY; a finished line is the answer the program waited for.
      m.emit('signIn.output', { signInId, data: data.replace(/\r/g, '\r\n') });
      live.typed += data;
      if (!live.typed.includes('\r')) return null;
      const answer = live.typed.trim();
      live.typed = '';
      if (live.script.finish === 'after-code') {
        if (answer.length < 6) {
          finishSignIn(signInId, 'failed', 'The code was not accepted. Start the sign-in again.');
        } else {
          m.emit('signIn.output', {
            signInId,
            data: `\r\nLong-lived authentication token created:\r\n\r\n  [token kept by Kozmo]\r\n\r\nStore this token securely.\r\n`,
          });
          later(300, () => finishSignIn(signInId, 'succeeded', null));
        }
      } else if (live.script.finish === 'after-choice') {
        m.emit('signIn.output', {
          signInId,
          data: `\r\nGo to ${ansi.blue}https://github.com/login/device${ansi.reset} and enter ${ansi.bold}WDJB-MJHT${ansi.reset}\r\nWaiting for authorization…\r\n`,
        });
        live.session = {
          ...live.session,
          link: 'https://github.com/login/device',
          userCode: 'WDJB-MJHT',
        };
        m.emit('signIn.changed', { session: live.session });
        later(6000, () => finishSignIn(signInId, 'succeeded', null));
      }
      return null;
    },
    'connections.signIn.submitCode': ({ signInId, code }) => {
      const live = signIns.get(signInId);
      if (!live) throw new KozmoError('NOT_FOUND');
      if (live.session.state !== 'running') return null;
      if (code.length < 6)
        later(600, () =>
          finishSignIn(signInId, 'failed', 'The code was not accepted. Start the sign-in again.'),
        );
      else later(900, () => finishSignIn(signInId, 'succeeded', null));
      return null;
    },
    'connections.signIn.resize': () => null,
    'connections.signIn.cancel': ({ signInId }) => {
      if (!signIns.has(signInId)) throw new KozmoError('NOT_FOUND');
      finishSignIn(signInId, 'cancelled', null);
      return null;
    },
    'bots.list': ({ includeArchived }) =>
      [...m.bots.values()]
        .filter((b) => includeArchived || b.archivedAt === null)
        .sort((a, b) => a.position - b.position),
    'bots.get': ({ botId }) => m.bot(botId),
    'bots.reorder': ({ botIds }) => {
      if (new Set(botIds).size !== botIds.length)
        throw new KozmoError('VALIDATION', 'A bot appears twice in the order.');
      const all = [...m.bots.values()].sort((a, b) => a.position - b.position);
      for (const id of botIds) m.bot(id);
      const order = [...botIds, ...all.filter((b) => !botIds.includes(b.id)).map((b) => b.id)];
      for (const bot of all) {
        const position = order.indexOf(bot.id);
        if (bot.position !== position) updateBot({ ...bot, position });
      }
      return [...m.bots.values()]
        .filter((b) => b.archivedAt === null)
        .sort((a, b) => a.position - b.position);
    },
    'bots.create': (input) => {
      const provider = mockProviders.find((p) => p.id === input.providerId);
      if (!provider) throw new KozmoError('NOT_FOUND');
      if (!provider.computerKinds.includes(input.computer.kind))
        throw new KozmoError('VALIDATION', `${provider.name} cannot run on this kind of computer.`);
      if (input.computer.kind === 'container' && m.engine.state !== 'found')
        throw new KozmoError('ENGINE_MISSING');
      const bot = m.createBot({
        name: input.name,
        role: input.role,
        instructions: input.instructions,
        providerId: input.providerId,
        kind: input.computer.kind,
        avatar: input.avatar,
      });
      const full = updateBot({
        ...bot,
        model: input.model,
        autonomy: input.autonomy ?? bot.autonomy,
        agentCommand: input.agentCommand,
      });
      m.emit('computer.changed', { computer: m.computer(full.computerId) });
      if (!m.firstRun.completed) {
        m.firstRun = {
          completed: true,
          steps: {
            engine: m.firstRun.steps.engine === 'pending' ? 'skipped' : m.firstRun.steps.engine,
            connection:
              m.firstRun.steps.connection === 'pending' ? 'skipped' : m.firstRun.steps.connection,
            bot: 'done',
          },
        };
        m.emit('firstRun.changed', { state: m.firstRun });
      }
      return full;
    },
    'bots.update': ({ botId, patch }) => {
      const next = { ...m.bot(botId), updatedAt: Date.now() };
      for (const [key, value] of Object.entries(patch))
        if (value !== undefined) Object.assign(next, { [key]: value });
      return updateBot(next);
    },
    'bots.archive': ({ botId }) => updateBot({ ...m.bot(botId), archivedAt: Date.now() }),
    'bots.restore': ({ botId }) => updateBot({ ...m.bot(botId), archivedAt: null }),
    'bots.delete': ({ botId }) => {
      const bot = m.bot(botId);
      for (const [conversationId, run] of m.running)
        if (m.conversations.get(conversationId)?.botId === botId) m.finish(run, 'cancelled', null);
      m.bots.delete(botId);
      m.computers.delete(bot.computerId);
      for (const conversation of [...m.conversations.values()])
        if (conversation.botId === botId) m.conversations.delete(conversation.id);
      m.emit('bot.removed', { botId });
      m.emit('computer.removed', { computerId: bot.computerId });
      return null;
    },
    'bots.activity': () => [...m.bots.keys()].map((id) => m.activity(id)),
    'bots.memory.read': ({ botId }) => {
      const computer = m.computer(m.bot(botId).computerId);
      const file = files(computer.id).get(
        `${computer.homePath === '/' ? '' : computer.homePath}/MEMORY.md`,
      );
      return { text: file?.content ?? '' };
    },
    'bots.memory.write': ({ botId, text }) => {
      const computer = m.computer(m.bot(botId).computerId);
      files(computer.id).set(`${computer.homePath === '/' ? '' : computer.homePath}/MEMORY.md`, {
        kind: 'file',
        content: text,
        encoding: 'text',
        modifiedAt: Date.now(),
      });
      return null;
    },
    'conversations.list': ({ botId, includeArchived }) =>
      [...m.conversations.values()]
        .filter((c) => c.botId === botId && (includeArchived || c.archivedAt === null))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    'conversations.get': ({ conversationId }) => m.conversation(conversationId),
    'conversations.create': ({ botId, title }) => {
      m.bot(botId);
      const conversation = m.createConversation(botId, title);
      m.emit('conversation.changed', { conversation });
      return conversation;
    },
    'conversations.rename': ({ conversationId, title }) =>
      updateConversation({ ...m.conversation(conversationId), title, titleIsCustom: true }),
    'conversations.archive': ({ conversationId }) => {
      const run = m.running.get(conversationId);
      if (run) m.finish(run, 'cancelled', null);
      return updateConversation({ ...m.conversation(conversationId), archivedAt: Date.now() });
    },
    'conversations.restore': ({ conversationId }) =>
      updateConversation({ ...m.conversation(conversationId), archivedAt: null }),
    'conversations.delete': ({ conversationId }) => {
      const conversation = m.conversation(conversationId);
      const run = m.running.get(conversationId);
      if (run) m.finish(run, 'cancelled', null);
      m.conversations.delete(conversationId);
      m.emit('conversation.removed', { conversationId, botId: conversation.botId });
      return null;
    },
    'conversations.items': ({ conversationId, beforeSeq, limit }) => {
      m.conversation(conversationId);
      m.flush(conversationId);
      const all = (m.items.get(conversationId) ?? []).filter(
        (i) => beforeSeq === null || i.seq < beforeSeq,
      );
      return { items: all.slice(-limit), hasMore: all.length > limit };
    },
    'conversations.turns': ({ conversationId }) => m.turns.get(conversationId) ?? [],
    'conversations.send': ({ conversationId, text }) => m.send(conversationId, text),
    'conversations.cancel': ({ conversationId }) => {
      const run = m.running.get(conversationId);
      if (!run) throw new KozmoError('NO_TURN_IN_PROGRESS');
      m.finish(run, 'cancelled', null);
      return null;
    },
    'approvals.list': () =>
      [...m.running.values()].flatMap((r) => (r.approval ? [r.approval] : [])),
    'approvals.respond': ({ approvalId, optionId }) => {
      const run = [...m.running.values()].find((r) => r.approval?.id === approvalId);
      if (!run?.approval || !run.onApproval) throw new KozmoError('APPROVAL_CLOSED');
      if (!run.approval.options.some((o) => o.id === optionId)) throw new KozmoError('VALIDATION');
      const answered: Approval = {
        ...run.approval,
        state: 'answered',
        chosenOptionId: optionId,
        decidedAt: Date.now(),
      };
      run.onApproval(optionId);
      return answered;
    },
    'computers.engine': () => new Promise((resolve) => later(250, () => resolve(m.engine))),
    'computers.list': () => [...m.computers.values()],
    'computers.get': ({ computerId }) => m.computer(computerId),
    'computers.start': async ({ computerId }) => {
      await m.prepare(computerId);
      return m.computer(computerId);
    },
    'computers.stop': ({ computerId }) => {
      closeTerminals(computerId);
      return m.setComputer({ ...m.computer(computerId), state: 'stopped', error: null });
    },
    'computers.reset': async ({ computerId }) => {
      closeTerminals(computerId);
      const computer = m.computer(computerId);
      if (computer.kind === 'local')
        return m.setComputer({ ...computer, state: 'stopped', error: null });
      m.setComputer({ ...computer, state: 'missing', error: null });
      await m.prepare(computerId, () => true, false);
      return m.computer(computerId);
    },
    'computers.erase': async ({ computerId }) => {
      closeTerminals(computerId);
      const computer = m.computer(computerId);
      m.files.set(computerId, seedFiles(computer.homePath, Date.now(), true));
      if (computer.kind === 'local')
        return m.setComputer({ ...computer, state: 'stopped', error: null });
      m.setComputer({ ...computer, state: 'missing', error: null });
      await m.prepare(computerId, () => true, false);
      return m.computer(computerId);
    },
    'computers.stats': ({ computerId }) => {
      const computer = m.computer(computerId);
      cpu = Math.max(0.4, Math.min(96, cpu + (Math.random() - 0.45) * 6));
      if (computer.kind === 'local')
        return {
          computerId,
          cpuPercent: null,
          memoryBytes: null,
          memoryLimitBytes: null,
          diskBytes: 840 * 1024 * 1024,
          processCount: 3,
        };
      return {
        computerId,
        cpuPercent: cpu,
        memoryBytes: Math.round((380 + cpu * 6) * 1024 * 1024),
        memoryLimitBytes: 4 * 1024 * 1024 * 1024,
        diskBytes: Math.round(1.6 * 1024 * 1024 * 1024),
        processCount: 9,
      };
    },
    'computers.shareFolder': ({ computerId, name, readOnly }) => {
      const computer = m.computer(computerId);
      if (computer.sharedFolders.some((f) => f.name === name))
        throw new KozmoError('FILE_EXISTS', 'Another shared folder already uses this name.');
      return m.setComputer({
        ...computer,
        sharedFolders: [
          ...computer.sharedFolders,
          { name, hostPath: `/home/you/Projects/${name}`, readOnly },
        ],
      });
    },
    'computers.unshareFolder': ({ computerId, name }) => {
      const computer = m.computer(computerId);
      return m.setComputer({
        ...computer,
        sharedFolders: computer.sharedFolders.filter((f) => f.name !== name),
      });
    },
    'computers.setSharedFolderReadOnly': ({ computerId, name, readOnly }) => {
      const computer = m.computer(computerId);
      if (!computer.sharedFolders.some((f) => f.name === name))
        throw new KozmoError('NOT_FOUND', 'No folder is shared under this name.');
      return m.setComputer({
        ...computer,
        sharedFolders: computer.sharedFolders.map((f) =>
          f.name === name ? { ...f, readOnly } : f,
        ),
      });
    },
    'computers.files.list': ({ computerId, path }) => {
      requireRunning(computerId);
      const computer = m.computer(computerId);
      if (path === '/shared') {
        return computer.sharedFolders.map((f) => ({
          name: f.name,
          path: `/shared/${f.name}`,
          type: 'directory' as const,
          sizeBytes: 0,
          modifiedAt: Date.now(),
        }));
      }
      if (path.startsWith('/shared/'))
        return [
          {
            name: 'README.md',
            path: `${path}/README.md`,
            type: 'file' as const,
            sizeBytes: 64,
            modifiedAt: Date.now() - DAY,
          },
        ];
      return fileEntries(files(computerId), path);
    },
    'computers.files.read': ({ computerId, path, maxBytes }) => {
      requireRunning(computerId);
      if (path.startsWith('/shared/'))
        return {
          path,
          encoding: 'text',
          content: '# Shared folder\n\nThis folder lives on your machine.\n',
          sizeBytes: 52,
          truncated: false,
        };
      const file = files(computerId).get(path);
      if (!file || file.kind !== 'file') throw new KozmoError('FILE_NOT_FOUND');
      return {
        path,
        encoding: file.encoding,
        content: file.content.slice(0, maxBytes),
        sizeBytes: file.content.length,
        truncated: file.content.length > maxBytes,
      };
    },
    'computers.files.write': ({ computerId, path, text }) => {
      requireRunning(computerId);
      files(computerId).set(path, {
        kind: 'file',
        content: text,
        encoding: 'text',
        modifiedAt: Date.now(),
      });
      return null;
    },
    'computers.files.mkdir': ({ computerId, path }) => {
      requireRunning(computerId);
      const map = files(computerId);
      if (map.has(path) || [...map.keys()].some((k) => k.startsWith(`${path}/`)))
        throw new KozmoError('FILE_EXISTS');
      map.set(path, { kind: 'directory', content: '', encoding: 'text', modifiedAt: Date.now() });
      return null;
    },
    'computers.files.rename': ({ computerId, path, newName }) => {
      requireRunning(computerId);
      const map = files(computerId);
      const target = `${path.slice(0, path.lastIndexOf('/'))}/${newName}`;
      if (map.has(target)) throw new KozmoError('FILE_EXISTS');
      let found = false;
      for (const [key, value] of [...map]) {
        if (key === path || key.startsWith(`${path}/`)) {
          map.delete(key);
          map.set(target + key.slice(path.length), value);
          found = true;
        }
      }
      if (!found) throw new KozmoError('FILE_NOT_FOUND');
      return null;
    },
    'computers.files.remove': ({ computerId, path }) => {
      requireRunning(computerId);
      const map = files(computerId);
      for (const key of [...map.keys()])
        if (key === path || key.startsWith(`${path}/`)) map.delete(key);
      return null;
    },
    'computers.files.upload': ({ computerId, directory }) => {
      requireRunning(computerId);
      const path = `${directory === '/' ? '' : directory}/uploaded-notes.md`;
      files(computerId).set(path, {
        kind: 'file',
        content: '# Uploaded\n\nA file from this machine.\n',
        encoding: 'text',
        modifiedAt: Date.now(),
      });
      return [path];
    },
    'computers.files.download': ({ computerId }) => {
      requireRunning(computerId);
      return { saved: true };
    },
    'computers.openTerminal': ({ computerId }) => {
      const computer = m.computer(computerId);
      if (computer.kind === 'container' && computer.state !== 'running') startComputer(computerId);
      const tty = computer.kind === 'container';
      const bot = m.bots.get(computer.botId);
      const user = tty ? 'root' : 'you';
      const host = (bot?.name ?? 'kozmo').toLowerCase();
      const terminal: MockTerminal = {
        id: newId('terminal'),
        computerId,
        tty,
        cwd: computer.homePath,
        line: '',
        prompt: () => {
          const dir = terminal.cwd === computer.homePath ? '~' : terminal.cwd;
          return `${ansi.blue}${user}@${host}${ansi.reset}:${ansi.cyan}${dir}${ansi.reset}${tty ? '#' : '$'} `;
        },
      };
      terminals.set(terminal.id, terminal);
      later(tty && computer.state !== 'running' ? 1400 : 80, () => {
        if (!terminals.has(terminal.id)) return;
        write(
          terminal,
          `${ansi.dim}Simulated shell. Type help to see what it understands.${ansi.reset}\r\n`,
        );
        write(terminal, terminal.prompt());
      });
      return { id: terminal.id, computerId, tty, state: 'open', exitCode: null };
    },
    'terminals.write': ({ terminalId, data }) => {
      const terminal = terminals.get(terminalId);
      if (!terminal) throw new KozmoError('NOT_FOUND', 'This terminal has ended.');
      if (!terminal.tty) {
        // Piped shell: whole lines arrive, already echoed by the interface.
        for (const line of data.split('\n').slice(0, -1)) runLine(terminal, line);
        if (data === '\u0003') write(terminal, terminal.prompt());
        return null;
      }
      for (const char of data) {
        if (char === '\r') {
          write(terminal, '\r\n');
          const line = terminal.line;
          terminal.line = '';
          runLine(terminal, line);
        } else if (char === '\u007f') {
          if (terminal.line) {
            terminal.line = terminal.line.slice(0, -1);
            write(terminal, '\b \b');
          }
        } else if (char === '\u0003') {
          terminal.line = '';
          write(terminal, `^C\r\n${terminal.prompt()}`);
        } else if (char >= ' ') {
          terminal.line += char;
          write(terminal, char);
        }
      }
      return null;
    },
    'terminals.resize': () => null,
    'terminals.close': ({ terminalId }) => {
      if (terminals.delete(terminalId)) m.emit('terminal.exit', { terminalId, exitCode: 0 });
      return null;
    },
  };
}

/** Creates the mock API and its backend. */
export function createMockApi(options: MockApiOptions = {}): {
  api: KozmoApi;
  backend: MockBackend;
} {
  const backend = new MockBackend(options);
  const handlers = mockHandlers(backend);
  const bridge: KozmoBridge = {
    invoke: (name, input) =>
      dispatchCall(handlers, name, input, undefined, {
        validateOutput: true,
        onUnexpectedError: (callName: string, error: unknown) => {
          console.error(`Mock call ${callName} failed`, error);
        },
      }),
    subscribe: (listener) => {
      // Deliver asynchronously, like IPC.
      const wrapped = (name: string, payload: unknown): void => {
        queueMicrotask(() => listener(name, payload));
      };
      backend.listeners.add(wrapped);
      return () => backend.listeners.delete(wrapped);
    },
  };
  const api = createApiClient(
    bridge,
    options.onListenerError ??
      ((event, error) => console.error(`Listener for ${event} failed`, error)),
  );
  return { api, backend };
}
