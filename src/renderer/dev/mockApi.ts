/**
 * A complete in-browser implementation of the Kozmo API, for `npm run dev:ui` and renderer
 * tests. It goes through the same schema validation as the real IPC (`dispatchCall`), keeps
 * everything in memory, and simulates streaming turns, tool calls, approvals and cancel.
 *
 * Scripted behaviour, chosen by the message text:
 * - contains "permission": asks for approval before running a command;
 * - contains "tools": shows a few tool calls with a diff and terminal output;
 * - contains "error": the turn fails;
 * - contains "long": streams a long Markdown reply;
 * - anything else: streams a short reply.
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
  type Bot,
  type BotActivity,
  type Computer,
  type Connection,
  type Conversation,
  type FileEntry,
  type FirstRunState,
  type Item,
  type ItemChange,
  type ProviderInfo,
  type Settings,
  type SignInSession,
  type Turn,
} from '../../shared/model';

export interface MockApiOptions {
  /** Milliseconds between streamed chunks. */
  chunkDelayMs?: number;
  /** Start with the scripted team (default) or empty. */
  seed?: boolean;
  /** Logs failed listeners; defaults to `console.error`. */
  onListenerError?: (event: EventName, error: unknown) => void;
}

const providers: ProviderInfo[] = [
  {
    id: 'mock-claude',
    name: 'Claude Code',
    description: 'Simulated in the browser.',
    homepage: 'https://www.anthropic.com/claude-code',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key'],
    apiKeyLabel: 'Anthropic API key',
    apiKeyHelpUrl: 'https://console.anthropic.com/',
    models: [
      { id: 'opus', label: 'Opus', description: 'Most capable.' },
      { id: 'sonnet', label: 'Sonnet', description: 'Fast and capable.' },
    ],
    defaultModel: 'sonnet',
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
    autonomyLevels: {
      container: ['ask', 'auto-edit', 'full'],
      local: ['ask', 'auto-edit', 'full'],
    },
    connectionMethods: [
      {
        method: 'subscription',
        label: 'Claude Pro or Max subscription',
        instructions: 'Open the link, sign in, then paste the code into the terminal.',
        unlocks: 'Claude Pro, Max',
        computerKinds: ['container'],
      },
      {
        method: 'api-key',
        label: 'Anthropic API key',
        instructions: 'Paste a key from the Anthropic Console.',
        unlocks: null,
        computerKinds: ['container', 'local'],
      },
    ],
    local: { found: false, programs: ['claude-agent-acp'], installHint: 'Install it with npm.' },
    worksWithoutSignIn: false,
    verifiedVersion: '0.0.0-mock',
  },
  {
    id: 'custom',
    name: 'Custom agent',
    description: 'Any program that speaks the Agent Client Protocol.',
    homepage: 'https://agentclientprotocol.com',
    computerKinds: ['container', 'local'],
    signInMethods: ['local-login'],
    apiKeyLabel: null,
    apiKeyHelpUrl: null,
    models: [],
    defaultModel: null,
    needsAgentCommand: true,
    available: true,
    unavailableReason: null,
    autonomyLevels: {
      container: ['ask', 'auto-edit', 'full'],
      local: ['ask', 'auto-edit', 'full'],
    },
    connectionMethods: [],
    local: null,
    worksWithoutSignIn: true,
    verifiedVersion: null,
  },
];

let idCounter = 0;
const newId = (prefix: string): string =>
  `${prefix}-${(++idCounter).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const lorem =
  'Kozmo bots work on their own computers. This reply is simulated in the browser so that the interface can be designed without Electron. ';

function longMarkdown(): string {
  const parts = ['## A longer answer\n\n'];
  for (let i = 0; i < 12; i++) {
    parts.push(`${lorem.repeat(3)}\n\n`);
    if (i % 4 === 1)
      parts.push(
        '```ts\nexport function hello(name: string): string {\n  return `Hello, ${name}`;\n}\n```\n\n',
      );
    if (i % 4 === 3) parts.push('- first point\n- second point\n- third point\n\n');
  }
  return parts.join('');
}

interface RunningTurn {
  turn: Turn;
  timers: Set<ReturnType<typeof setTimeout>>;
  approval: Approval | null;
  onApproval: ((optionId: string | null) => void) | null;
}

/** The in-memory backend. Exposed for tests that need to inspect it. */
export class MockBackend {
  readonly listeners = new Set<(name: string, payload: unknown) => void>();
  readonly bots = new Map<string, Bot>();
  readonly computers = new Map<string, Computer>();
  readonly conversations = new Map<string, Conversation>();
  readonly items = new Map<string, Item[]>();
  readonly turns = new Map<string, Turn[]>();
  readonly files = new Map<string, Map<string, string>>();
  readonly connections = new Map<string, Connection>();
  readonly running = new Map<string, RunningTurn>();
  settings: Settings = { ...defaultSettings };
  firstRun: FirstRunState = {
    completed: false,
    steps: { engine: 'pending', connection: 'pending', bot: 'pending' },
  };
  readonly #delay: number;
  readonly #pending = new Map<string, Map<string, ItemChange>>();

  constructor(options: MockApiOptions) {
    this.#delay = options.chunkDelayMs ?? 25;
    for (const provider of providers) {
      this.connections.set(provider.id, {
        providerId: provider.id,
        state: provider.id === 'custom' ? 'connected' : 'disconnected',
        method: provider.id === 'custom' ? 'local-login' : null,
        detail: null,
        error: null,
        checkedAt: null,
        verified: false,
        verifiedAt: null,
      });
    }
    if (options.seed ?? true) this.#seed();
  }

  emit<E extends EventName>(name: E, payload: EventPayload<E>): void {
    for (const listener of this.listeners) listener(name, payload);
  }

  #seed(): void {
    const now = Date.now();
    const ada = this.createBot({
      name: 'Ada',
      role: 'Researcher',
      instructions: 'Find sources and summarise them.',
      providerId: 'mock-claude',
      kind: 'container',
      palette: 'ocean',
    });
    this.createBot({
      name: 'Linus',
      role: 'Engineer',
      instructions: 'Keep the build green.',
      providerId: 'mock-claude',
      kind: 'local',
      palette: 'moss',
    });
    const conversation = this.createConversation(ada.id, 'Market research');
    const turnId = newId('turn');
    const transcript: Item[] = [
      {
        id: newId('item'),
        conversationId: conversation.id,
        turnId,
        seq: 0,
        createdAt: now,
        type: 'user-message',
        text: 'What changed in the market this week?',
      },
      {
        id: newId('item'),
        conversationId: conversation.id,
        turnId,
        seq: 1,
        createdAt: now,
        type: 'thought',
        text: 'Look at the three main sources first.',
      },
      {
        id: newId('item'),
        conversationId: conversation.id,
        turnId,
        seq: 2,
        createdAt: now,
        type: 'tool-call',
        toolCallId: 'seed-1',
        kind: 'fetch',
        title: 'Fetch https://example.com/news',
        status: 'completed',
        input: 'https://example.com/news',
        output: '200 OK',
        diffs: [],
        terminalOutput: null,
        locations: [],
        truncated: false,
      },
      {
        id: newId('item'),
        conversationId: conversation.id,
        turnId,
        seq: 3,
        createdAt: now,
        type: 'bot-message',
        text: '## Summary\n\nThree things changed:\n\n1. Prices\n2. Supply\n3. Demand',
      },
    ];
    this.items.set(conversation.id, transcript);
    this.turns.set(conversation.id, [
      {
        id: turnId,
        conversationId: conversation.id,
        state: 'completed',
        stopReason: 'end_turn',
        usage: null,
        error: null,
        startedAt: now,
        endedAt: now,
      },
    ]);
  }

  createBot(spec: {
    name: string;
    role: string;
    instructions: string;
    providerId: string;
    kind: 'local' | 'container';
    palette: Bot['avatar']['palette'];
  }): Bot {
    const now = Date.now();
    const botId = newId('bot');
    const computerId = newId('computer');
    const computer: Computer = {
      id: computerId,
      botId,
      kind: spec.kind,
      state: 'stopped',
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
      avatar: { body: 'round', face: 'smile', palette: spec.palette, accessory: 'none' },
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
    };
    this.computers.set(computerId, computer);
    this.bots.set(botId, bot);
    this.files.set(computerId, new Map([['/MEMORY.md', '# Memory\n']]));
    return bot;
  }

  createConversation(botId: string, title: string | null): Conversation {
    const now = Date.now();
    const conversation: Conversation = {
      id: newId('conversation'),
      botId,
      title: title ?? 'New conversation',
      titleIsCustom: title !== null,
      agentSessionId: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    this.conversations.set(conversation.id, conversation);
    this.items.set(conversation.id, []);
    this.turns.set(conversation.id, []);
    return conversation;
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

  appendText(
    item: Extract<Item, { type: 'bot-message' }>,
    text: string,
  ): Extract<Item, { type: 'bot-message' }> {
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
    const now = Date.now();
    const turn: Turn = {
      id: newId('turn'),
      conversationId,
      state: 'running',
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
    void this.#script(run, text.toLowerCase());
    return { turn, item };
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

  async #stream(run: RunningTurn, text: string): Promise<boolean> {
    const conversationId = run.turn.conversationId;
    let item: Extract<Item, { type: 'bot-message' }> = {
      id: newId('item'),
      conversationId,
      turnId: run.turn.id,
      seq: this.nextSeq(conversationId),
      createdAt: Date.now(),
      type: 'bot-message',
      text: '',
    };
    this.addItem(item);
    const words = text.split(/(?<=\s)/);
    for (let i = 0; i < words.length; i += 3) {
      if (!(await this.#wait(run, this.#delay))) return false;
      item = this.appendText(item, words.slice(i, i + 3).join(''));
    }
    return true;
  }

  async #script(run: RunningTurn, text: string): Promise<void> {
    const conversationId = run.turn.conversationId;
    const base = () => ({
      id: newId('item'),
      conversationId,
      turnId: run.turn.id,
      seq: this.nextSeq(conversationId),
      createdAt: Date.now(),
    });
    if (text.includes('error')) {
      if (!(await this.#stream(run, 'Trying… '))) return;
      this.addItem({
        ...base(),
        type: 'notice',
        level: 'error',
        code: 'AGENT_ERROR',
        message: 'The bot’s agent program reported an error.',
      });
      this.finish(run, 'failed', new KozmoError('AGENT_ERROR').toUserError());
      return;
    }
    if (text.includes('tools') || text.includes('permission')) {
      const tool: Extract<Item, { type: 'tool-call' }> = {
        ...base(),
        type: 'tool-call',
        toolCallId: newId('tool'),
        kind: 'execute',
        title: 'Run npm test',
        status: 'pending',
        input: 'npm test',
        output: null,
        diffs: [],
        terminalOutput: null,
        locations: [],
        truncated: false,
      };
      this.addItem(tool);
      if (text.includes('permission')) {
        const approvalId = newId('approval');
        const approvalItem: ApprovalRequestItem = {
          ...base(),
          type: 'approval-request',
          approvalId,
          toolCallId: tool.toolCallId,
          title: 'Run npm test',
          toolKind: 'execute',
          options: [
            { id: 'allow', label: 'Allow once', kind: 'allow-once' },
            { id: 'always', label: 'Always allow', kind: 'allow-always' },
            { id: 'deny', label: 'Deny', kind: 'deny-once' },
          ],
          state: 'pending',
          chosenOptionId: null,
        };
        this.addItem(approvalItem);
        const botId = this.conversation(conversationId).botId;
        run.approval = {
          id: approvalId,
          conversationId,
          botId,
          turnId: run.turn.id,
          itemId: approvalItem.id,
          toolCallId: tool.toolCallId,
          title: approvalItem.title,
          toolKind: 'execute',
          options: approvalItem.options,
          state: 'pending',
          chosenOptionId: null,
          createdAt: Date.now(),
          decidedAt: null,
        };
        this.setTurn(conversationId, (run.turn = { ...run.turn, state: 'waiting-approval' }));
        this.emit('bot.activity', { activity: this.activity(botId) });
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
        if (choice === null) return;
        this.setTurn(conversationId, (run.turn = { ...run.turn, state: 'running' }));
        if (choice === 'deny') {
          this.replaceItem({ ...tool, status: 'failed' });
          if (!(await this.#stream(run, 'Understood, I did not run it.'))) return;
          this.finish(run, 'completed', null);
          return;
        }
      }
      this.replaceItem({ ...tool, status: 'running', terminalOutput: '> kozmo@0.1.0 test\n' });
      if (!(await this.#wait(run, this.#delay * 10))) return;
      this.replaceItem({
        ...tool,
        status: 'completed',
        terminalOutput: '> kozmo@0.1.0 test\n\n 12 passed\n',
      });
      this.addItem({
        ...base(),
        type: 'tool-call',
        toolCallId: newId('tool'),
        kind: 'edit',
        title: 'Edit src/app.ts',
        status: 'completed',
        input: 'src/app.ts',
        output: null,
        diffs: [
          {
            path: '/root/src/app.ts',
            oldText: 'const a = 1;\n',
            newText: 'const a = 2;\n',
            truncated: false,
          },
        ],
        terminalOutput: null,
        locations: [],
        truncated: false,
      });
      if (!(await this.#stream(run, 'All tests pass, and I updated `src/app.ts`.'))) return;
      this.finish(run, 'completed', null);
      return;
    }
    if (!(await this.#stream(run, text.includes('long') ? longMarkdown() : lorem))) return;
    this.finish(run, 'completed', null);
    return;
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
    const now = Date.now();
    this.setTurn(conversationId, {
      ...run.turn,
      state,
      stopReason:
        state === 'completed' ? 'end_turn' : state === 'cancelled' ? 'cancelled' : 'error',
      usage: { contextUsed: 4200, contextSize: 200000, costAmount: null, costCurrency: null },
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

function fileEntries(files: Map<string, string>, directory: string): FileEntry[] {
  const prefix = directory.endsWith('/') ? directory : `${directory}/`;
  const entries = new Map<string, FileEntry>();
  for (const [filePath, content] of files) {
    if (!filePath.startsWith(prefix)) continue;
    const rest = filePath.slice(prefix.length);
    const [name, ...deeper] = rest.split('/');
    if (!name) continue;
    entries.set(name, {
      name,
      path: `${prefix}${name}`,
      type: deeper.length > 0 ? 'directory' : 'file',
      sizeBytes: deeper.length > 0 ? 0 : content.length,
      modifiedAt: Date.now(),
    });
  }
  return [...entries.values()].sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1,
  );
}

function mockHandlers(m: MockBackend): CallHandlers<void> {
  const signIns = new Map<string, SignInSession>();
  const terminals = new Set<string>();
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
  const setComputer = (computer: Computer): Computer => {
    m.computers.set(computer.id, computer);
    m.emit('computer.changed', { computer });
    return computer;
  };
  const files = (computerId: string): Map<string, string> => {
    m.computer(computerId);
    let map = m.files.get(computerId);
    if (!map) {
      map = new Map();
      m.files.set(computerId, map);
    }
    return map;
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

  return {
    'app.info': () => ({
      name: 'Kozmo',
      version: '0.0.0-mock',
      platform: 'linux',
      arch: 'x64',
      electronVersion: 'mock',
      chromeVersion: 'mock',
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
    'system.pickFolder': () => ({
      folderToken: newId('folder'),
      path: '/home/you/Projects/example',
    }),
    'providers.list': () => providers,
    'providers.models': ({ providerId }) => {
      const provider = providers.find((p) => p.id === providerId);
      if (!provider) throw new KozmoError('NOT_FOUND');
      return provider.models;
    },
    'connections.list': () => providers.map((p) => connection(p.id)),
    'connections.check': ({ providerId }) => ({ ...connection(providerId), checkedAt: Date.now() }),
    'connections.setApiKey': ({ providerId }) =>
      setConnection({
        providerId,
        state: 'connected',
        method: 'api-key',
        detail: null,
        error: null,
        checkedAt: Date.now(),
        verified: false,
        verifiedAt: null,
      }),
    'connections.setSubscriptionToken': ({ providerId }) =>
      setConnection({
        providerId,
        state: 'connected',
        method: 'subscription',
        detail: null,
        error: null,
        checkedAt: Date.now(),
        verified: false,
        verifiedAt: null,
      }),
    'connections.disconnect': ({ providerId }) =>
      setConnection({
        ...connection(providerId),
        state: 'disconnected',
        method: null,
        detail: null,
        checkedAt: Date.now(),
      }),
    'connections.signIn.start': ({ providerId, method }) => {
      const session: SignInSession = {
        id: newId('signin'),
        providerId,
        method,
        state: 'running',
        error: null,
        link: 'https://example.com/device',
        userCode: 'ABCD-1234',
        instructions: 'Open the link and enter the code.',
      };
      signIns.set(session.id, session);
      setTimeout(
        () =>
          m.emit('signIn.output', {
            signInId: session.id,
            data: 'Open https://example.com/device and enter the code ABCD-1234\r\n',
          }),
        50,
      );
      setTimeout(() => {
        if (signIns.get(session.id)?.state !== 'running') return;
        const done = { ...session, state: 'succeeded' as const };
        signIns.set(session.id, done);
        m.emit('signIn.changed', { session: done });
        setConnection({
          providerId,
          state: 'connected',
          method,
          detail: 'you@example.com',
          error: null,
          checkedAt: Date.now(),
          verified: false,
          verifiedAt: null,
        });
      }, 2000);
      return session;
    },
    'connections.signIn.input': ({ signInId }) => {
      if (!signIns.has(signInId)) throw new KozmoError('NOT_FOUND');
      return null;
    },
    'connections.signIn.resize': () => null,
    'connections.signIn.cancel': ({ signInId }) => {
      const session = signIns.get(signInId);
      if (!session) throw new KozmoError('NOT_FOUND');
      const cancelled = { ...session, state: 'cancelled' as const };
      signIns.set(signInId, cancelled);
      m.emit('signIn.changed', { session: cancelled });
      return null;
    },
    'bots.list': ({ includeArchived }) =>
      [...m.bots.values()].filter((b) => includeArchived || b.archivedAt === null),
    'bots.get': ({ botId }) => m.bot(botId),
    'bots.create': (input) => {
      if (!providers.some((p) => p.id === input.providerId)) throw new KozmoError('NOT_FOUND');
      const bot = m.createBot({
        name: input.name,
        role: input.role,
        instructions: input.instructions,
        providerId: input.providerId,
        kind: input.computer.kind,
        palette: input.avatar.palette,
      });
      const full = updateBot({
        ...bot,
        avatar: input.avatar,
        model: input.model,
        autonomy: input.autonomy ?? bot.autonomy,
        agentCommand: input.agentCommand,
      });
      m.emit('computer.changed', { computer: m.computer(full.computerId) });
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
      m.bots.delete(botId);
      m.computers.delete(bot.computerId);
      for (const conversation of [...m.conversations.values()])
        if (conversation.botId === botId) m.conversations.delete(conversation.id);
      m.emit('bot.removed', { botId });
      m.emit('computer.removed', { computerId: bot.computerId });
      return null;
    },
    'bots.activity': () => [...m.bots.keys()].map((id) => m.activity(id)),
    'bots.memory.read': ({ botId }) => ({
      text: files(m.bot(botId).computerId).get('/MEMORY.md') ?? '',
    }),
    'bots.memory.write': ({ botId, text }) => {
      files(m.bot(botId).computerId).set('/MEMORY.md', text);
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
    'computers.engine': () => ({
      state: 'found',
      name: 'Docker Engine',
      version: '28.0.0',
      endpoint: 'unix:///var/run/docker.sock',
      installHint: null,
      error: null,
      kind: 'docker',
      rootless: false,
      attempts: [
        { label: 'Docker Engine', endpoint: 'unix:///var/run/docker.sock', outcome: 'found' },
      ],
      checkedAt: Date.now(),
    }),
    'computers.list': () => [...m.computers.values()],
    'computers.get': ({ computerId }) => m.computer(computerId),
    'computers.start': ({ computerId }) =>
      setComputer({ ...m.computer(computerId), state: 'running' }),
    'computers.stop': ({ computerId }) =>
      setComputer({ ...m.computer(computerId), state: 'stopped' }),
    'computers.reset': ({ computerId }) =>
      setComputer({ ...m.computer(computerId), state: 'stopped' }),
    'computers.erase': ({ computerId }) => {
      m.files.set(computerId, new Map());
      return setComputer({ ...m.computer(computerId), state: 'missing' });
    },
    'computers.stats': ({ computerId }) => ({
      computerId,
      cpuPercent: 3.5,
      memoryBytes: 512 * 1024 * 1024,
      memoryLimitBytes: 4 * 1024 * 1024 * 1024,
      diskBytes: 1024 * 1024 * 1024,
      processCount: 7,
    }),
    'computers.shareFolder': ({ computerId, name, readOnly }) => {
      const computer = m.computer(computerId);
      return setComputer({
        ...computer,
        sharedFolders: [
          ...computer.sharedFolders,
          { name, hostPath: `/home/you/${name}`, readOnly },
        ],
      });
    },
    'computers.unshareFolder': ({ computerId, name }) => {
      const computer = m.computer(computerId);
      return setComputer({
        ...computer,
        sharedFolders: computer.sharedFolders.filter((f) => f.name !== name),
      });
    },
    'computers.files.list': ({ computerId, path }) => fileEntries(files(computerId), path),
    'computers.files.read': ({ computerId, path, maxBytes }) => {
      const content = files(computerId).get(path);
      if (content === undefined) throw new KozmoError('FILE_NOT_FOUND');
      return {
        path,
        encoding: 'text',
        content: content.slice(0, maxBytes),
        sizeBytes: content.length,
        truncated: content.length > maxBytes,
      };
    },
    'computers.files.write': ({ computerId, path, text }) => {
      files(computerId).set(path, text);
      return null;
    },
    'computers.files.mkdir': ({ computerId, path }) => {
      files(computerId).set(`${path}/.keep`, '');
      return null;
    },
    'computers.files.rename': ({ computerId, path, newName }) => {
      const map = files(computerId);
      const content = map.get(path);
      if (content === undefined) throw new KozmoError('FILE_NOT_FOUND');
      map.delete(path);
      map.set(`${path.slice(0, path.lastIndexOf('/'))}/${newName}`, content);
      return null;
    },
    'computers.files.remove': ({ computerId, path }) => {
      const map = files(computerId);
      for (const key of [...map.keys()])
        if (key === path || key.startsWith(`${path}/`)) map.delete(key);
      return null;
    },
    'computers.files.upload': () => [],
    'computers.files.download': () => ({ saved: false }),
    'computers.openTerminal': ({ computerId }) => {
      m.computer(computerId);
      const id = newId('terminal');
      terminals.add(id);
      setTimeout(() => m.emit('terminal.data', { terminalId: id, data: 'root@kozmo:~# ' }), 10);
      return { id, computerId, tty: true, state: 'open', exitCode: null };
    },
    'terminals.write': ({ terminalId, data }) => {
      if (!terminals.has(terminalId)) throw new KozmoError('NOT_FOUND');
      m.emit('terminal.data', {
        terminalId,
        data: data.replace(/\r?\n?$/, '\r\n') + 'root@kozmo:~# ',
      });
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
