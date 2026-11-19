import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { CallName } from '../shared/api';
import { KozmoError, describeError, type UserError } from '../shared/errors';
import type { CallHandlers, EventSink } from '../shared/ipc';
import {
  defaultAutonomyFor,
  type AppInfo,
  type Bot,
  type Connection,
  type Conversation,
  type FirstRunState,
  type ProviderManifest,
  type WindowState,
} from '../shared/model';
import { ItemBatcher, realScheduler, type Scheduler } from './agents/batcher';
import { AgentManager, defaultTimeouts, type AgentTimeouts } from './agents/manager';
import type { Computer, ComputerTerminal } from './computers/computer';
import { detectEngine } from './computers/container';
import { computerPathBase } from './computers/paths';
import { execHost } from './computers/process';
import { ComputerRegistry, toPublicComputer } from './computers/registry';
import { ProviderRegistry } from './providers';
import { isSafeExternalUrl } from './security';
import { Database } from './storage/database';
import { Store } from './storage/store';

/** What the core needs from the desktop shell. Electron implements it; tests fake it. */
export interface Platform {
  isDevelopment: boolean;
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  openExternal(url: string): Promise<void>;
  pickFolder(title: string | null): Promise<string | null>;
  pickFilesToUpload(): Promise<string[]>;
  pickSaveLocation(defaultName: string): Promise<string | null>;
  window: {
    getState(): WindowState;
    minimize(): void;
    toggleMaximize(): void;
    close(): void;
  };
  quit(): void;
  /** The OS keychain, through Electron `safeStorage`. */
  secrets: {
    isAvailable(): Promise<boolean>;
    encrypt(text: string): Promise<Uint8Array>;
    decrypt(data: Uint8Array): Promise<string>;
  };
}

export interface CoreOptions {
  dataDir: string;
  platform: Platform;
  events: EventSink;
  /** Electron (with ELECTRON_RUN_AS_NODE) or Node, used to run Node-based agents. */
  nodeExecutable: string;
  fakeAgentPath: string;
  /** Offer the fake agent. */
  includeDevelopmentProviders: boolean;
  timeouts?: Partial<AgentTimeouts>;
  scheduler?: Scheduler;
  log: (message: string) => void;
}

const platformName = (): AppInfo['platform'] =>
  process.platform === 'linux' || process.platform === 'darwin' || process.platform === 'win32'
    ? process.platform
    : 'other';

/** Calls that work even when storage failed to open, so the interface can explain. */
const callsWithoutStorage: readonly CallName[] = [
  'app.info',
  'app.openExternal',
  'app.quit',
  'window.getState',
  'window.minimize',
  'window.toggleMaximize',
  'window.close',
];

interface Services {
  store: Store;
  computers: ComputerRegistry;
  agents: AgentManager;
  batcher: ItemBatcher;
}

/**
 * The core: storage, computers, agents, providers and connections, behind the API handlers.
 */
export class Core {
  readonly handlers: CallHandlers<void>;
  readonly startupError: UserError | null;
  readonly #options: CoreOptions;
  readonly #services: Services | null;
  readonly #providers: ProviderRegistry;
  readonly #folderTokens = new Map<string, string>();
  readonly #terminals = new Map<string, { terminal: ComputerTerminal; computerId: string }>();

  constructor(options: CoreOptions) {
    this.#options = options;
    this.#providers = new ProviderRegistry({
      includeDevelopment: options.includeDevelopmentProviders,
    });
    let services: Services | null = null;
    let startupError: UserError | null = null;
    try {
      services = this.#openServices();
    } catch (error) {
      options.log(`Storage failed to open: ${describeError(error)}`);
      startupError =
        error instanceof KozmoError ? error.toUserError() : new KozmoError('STORAGE').toUserError();
    }
    this.#services = services;
    this.startupError = startupError;
    this.handlers = this.#guard(this.#buildHandlers());
  }

  #openServices(): Services {
    const { dataDir, events, log } = this.#options;
    mkdirSync(dataDir, { recursive: true });
    const store = new Store(Database.open(path.join(dataDir, 'kozmo.db')));
    const computers = new ComputerRegistry(store, events, path.join(dataDir, 'computers'));
    const batcher = new ItemBatcher(
      {
        persist: (items) => store.saveItems(items, Date.now()),
        deliver: (conversationId, changes) =>
          events.emit('item.upsert', { conversationId, changes }),
      },
      this.#options.scheduler ?? realScheduler,
    );
    const agents = new AgentManager({
      store,
      events,
      computers,
      providers: this.#providers,
      batcher,
      timeouts: { ...defaultTimeouts, ...this.#options.timeouts },
      launchVariables: () => ({
        node: this.#options.nodeExecutable,
        fakeAgent: this.#options.fakeAgentPath,
      }),
      credentialsEnv: (providerId) => this.#credentialsEnv(store, providerId),
      clientVersion: this.#options.platform.appVersion,
      newId: randomUUID,
      now: Date.now,
      log,
    });
    agents.recoverInterruptedTurns();
    return { store, computers, agents, batcher };
  }

  get #s(): Services {
    if (!this.#services) throw new KozmoError(this.startupError?.code ?? 'STORAGE');
    return this.#services;
  }

  #guard(handlers: CallHandlers<void>): CallHandlers<void> {
    if (!this.startupError) return handlers;
    const error = this.startupError;
    const guarded = { ...handlers } as Record<CallName, unknown>;
    for (const name of Object.keys(handlers) as CallName[]) {
      if (!callsWithoutStorage.includes(name)) {
        guarded[name] = () => {
          throw KozmoError.fromUserError(error);
        };
      }
    }
    return guarded as CallHandlers<void>;
  }

  /** Stops agents and computers and closes storage. Idempotent. */
  async shutdown(): Promise<void> {
    const services = this.#services;
    if (!services) return;
    for (const { terminal } of this.#terminals.values()) terminal.close();
    this.#terminals.clear();
    await services.agents.shutdown();
    const settings = services.store.getSettings();
    if (!settings.keepComputersRunningOnQuit) await services.computers.stopAll();
    services.batcher.flushAll();
    services.store.db.close();
  }

  // --- Helpers ---------------------------------------------------------------------------------

  #bot(id: string): Bot {
    const bot = this.#s.store.getBot(id);
    if (!bot) throw new KozmoError('NOT_FOUND');
    return bot;
  }

  #conversation(id: string): Conversation {
    const conversation = this.#s.store.getConversation(id);
    if (!conversation) throw new KozmoError('NOT_FOUND');
    return conversation;
  }

  #emitBot(bot: Bot): void {
    this.#options.events.emit('bot.changed', { bot });
  }

  #emitConversation(conversation: Conversation): void {
    this.#options.events.emit('conversation.changed', { conversation });
  }

  #defaultConnection(manifest: ProviderManifest): Connection {
    const onlyLocal = manifest.signIn.every((s) => s.method === 'local-login' && s.check === null);
    return {
      providerId: manifest.id,
      state: onlyLocal ? 'connected' : 'disconnected',
      method: onlyLocal ? 'local-login' : null,
      detail: null,
      error: null,
      checkedAt: null,
    };
  }

  #connection(providerId: string): Connection {
    const manifest = this.#providers.get(providerId);
    return this.#s.store.getConnection(providerId) ?? this.#defaultConnection(manifest);
  }

  #saveConnection(connection: Connection): Connection {
    this.#s.store.saveConnection(connection);
    this.#options.events.emit('connection.changed', { connection });
    return connection;
  }

  async #credentialsEnv(store: Store, providerId: string): Promise<Record<string, string>> {
    const manifest = this.#providers.get(providerId);
    const apiKey = manifest.signIn.find((s) => s.method === 'api-key');
    if (apiKey?.method !== 'api-key' || apiKey.delivery.kind !== 'env') return {};
    const secret = store.getSecret(providerId);
    if (!secret) return {};
    const { secrets } = this.#options.platform;
    if (!(await secrets.isAvailable())) throw new KozmoError('SECURE_STORAGE_UNAVAILABLE');
    return { [apiKey.delivery.variable]: await secrets.decrypt(secret) };
  }

  #firstRun(update?: (state: FirstRunState) => FirstRunState): FirstRunState {
    const current = this.#s.store.getFirstRun();
    if (!update) return current;
    const next = update(current);
    next.completed = Object.values(next.steps).every((s) => s !== 'pending');
    this.#s.store.saveFirstRun(next);
    this.#options.events.emit('firstRun.changed', { state: next });
    return next;
  }

  #terminal(terminalId: string): ComputerTerminal {
    const entry = this.#terminals.get(terminalId);
    if (!entry) throw new KozmoError('NOT_FOUND', 'This terminal has closed.');
    return entry.terminal;
  }

  async #computerFor(computerId: string): Promise<Computer> {
    const computer = this.#s.computers.get(computerId);
    await computer.ensure();
    return computer;
  }

  // --- Handlers --------------------------------------------------------------------------------

  #buildHandlers(): CallHandlers<void> {
    const { platform, events } = this.#options;
    return {
      // App
      'app.info': () => ({
        name: 'Kozmo',
        version: platform.appVersion,
        platform: platformName(),
        arch: process.arch,
        electronVersion: platform.electronVersion,
        chromeVersion: platform.chromeVersion,
        isDevelopment: platform.isDevelopment,
        startupError: this.startupError,
      }),
      'app.openExternal': async ({ url }) => {
        if (!isSafeExternalUrl(url)) throw new KozmoError('UNSAFE_URL');
        await platform.openExternal(url);
        return null;
      },
      'app.quit': () => {
        platform.quit();
        return null;
      },
      'firstRun.get': () => this.#firstRun(),
      'firstRun.setStep': ({ step, state }) =>
        this.#firstRun((current) => ({ ...current, steps: { ...current.steps, [step]: state } })),

      // Window
      'window.getState': () => platform.window.getState(),
      'window.minimize': () => {
        platform.window.minimize();
        return null;
      },
      'window.toggleMaximize': () => {
        platform.window.toggleMaximize();
        return null;
      },
      'window.close': () => {
        platform.window.close();
        return null;
      },

      // Settings
      'settings.get': () => this.#s.store.getSettings(),
      'settings.update': (patch) => {
        const next = { ...this.#s.store.getSettings() };
        for (const [key, value] of Object.entries(patch)) {
          if (value !== undefined) Object.assign(next, { [key]: value });
        }
        this.#s.store.saveSettings(next);
        events.emit('settings.changed', { settings: next });
        return next;
      },

      'system.pickFolder': async ({ title }) => {
        const picked = await platform.pickFolder(title);
        if (picked === null) return null;
        const folderToken = randomUUID();
        this.#folderTokens.set(folderToken, picked);
        return { folderToken, path: picked };
      },

      // Providers and connections
      'providers.list': () => this.#providers.list().map((m) => this.#providers.info(m)),
      'providers.models': ({ providerId }) =>
        this.#providers.get(providerId).models.map((m) => ({ ...m })),
      'connections.list': () => this.#providers.list().map((m) => this.#connection(m.id)),
      'connections.check': async ({ providerId }) => {
        const manifest = this.#providers.get(providerId);
        const current = this.#connection(providerId);
        const localLogin = manifest.signIn.find((s) => s.method === 'local-login');
        if (current.method === 'api-key') {
          const hasSecret = this.#s.store.getSecret(providerId) !== null;
          return this.#saveConnection({
            ...current,
            state: hasSecret ? 'connected' : 'disconnected',
            checkedAt: Date.now(),
          });
        }
        if (localLogin?.method === 'local-login') {
          if (localLogin.check === null)
            return this.#saveConnection({
              ...this.#defaultConnection(manifest),
              checkedAt: Date.now(),
            });
          this.#saveConnection({ ...current, state: 'checking' });
          const result = await execHost(
            {
              command: localLogin.check.command,
              args: localLogin.check.args,
              cwd: homedir(),
              env: { ...process.env, ...localLogin.check.env },
            },
            { timeoutMs: 30_000 },
          ).catch(() => null);
          const ok = result?.exitCode === 0;
          return this.#saveConnection({
            providerId,
            state: ok ? 'connected' : 'disconnected',
            method: 'local-login',
            detail: null,
            error: ok ? null : new KozmoError('NOT_SIGNED_IN').toUserError(),
            checkedAt: Date.now(),
          });
        }
        return current;
      },
      'connections.setApiKey': async ({ providerId, apiKey }) => {
        const manifest = this.#providers.get(providerId);
        if (!manifest.signIn.some((s) => s.method === 'api-key')) {
          throw new KozmoError('VALIDATION', `${manifest.name} does not use an API key.`);
        }
        if (!(await platform.secrets.isAvailable()))
          throw new KozmoError('SECURE_STORAGE_UNAVAILABLE');
        const encrypted = await platform.secrets.encrypt(apiKey);
        return this.#s.store.transaction(() => {
          const connection = this.#saveConnection({
            providerId,
            state: 'connected',
            method: 'api-key',
            detail: null,
            error: null,
            checkedAt: Date.now(),
          });
          this.#s.store.setSecret(providerId, encrypted);
          return connection;
        });
      },
      'connections.disconnect': ({ providerId }) => {
        const manifest = this.#providers.get(providerId);
        this.#s.store.setSecret(providerId, null);
        return this.#saveConnection({
          ...this.#defaultConnection(manifest),
          checkedAt: Date.now(),
        });
      },
      'connections.signIn.start': ({ providerId, method }) => {
        const manifest = this.#providers.get(providerId);
        if (!manifest.signIn.some((s) => s.method === method)) {
          throw new KozmoError(
            'VALIDATION',
            `${manifest.name} does not offer this way to sign in.`,
          );
        }
        // NOT IMPLEMENTED YET: subscription sign-in runs in a short-lived container computer.
        throw new KozmoError(
          'NOT_AVAILABLE_YET',
          'Signing in with a subscription is not available in this version of Kozmo yet.',
        );
      },
      'connections.signIn.input': () => {
        throw new KozmoError('NOT_FOUND', 'This sign-in has ended.');
      },
      'connections.signIn.resize': () => {
        throw new KozmoError('NOT_FOUND', 'This sign-in has ended.');
      },
      'connections.signIn.cancel': () => {
        throw new KozmoError('NOT_FOUND', 'This sign-in has ended.');
      },

      // Bots
      'bots.list': ({ includeArchived }) => this.#s.store.listBots(includeArchived),
      'bots.get': ({ botId }) => this.#bot(botId),
      'bots.create': (input) => {
        const { store, computers } = this.#s;
        const manifest = this.#providers.get(input.providerId);
        this.#providers.assertSupports(manifest, input.computer.kind);
        if (input.computer.kind === 'container') {
          throw new KozmoError(
            'NOT_AVAILABLE_YET',
            'Container computers are not available in this version of Kozmo yet. Use a local computer.',
          );
        }
        if (manifest.start === null && input.agentCommand === null) {
          throw new KozmoError('VALIDATION', 'Give the command that starts this agent.');
        }
        let localPath: string | null = null;
        if (input.computer.folderToken !== null) {
          localPath = this.#folderTokens.get(input.computer.folderToken) ?? null;
          if (localPath === null) throw new KozmoError('VALIDATION', 'Pick the folder again.');
        }
        const now = Date.now();
        const botId = randomUUID();
        const computerId = randomUUID();
        const bot: Bot = {
          id: botId,
          name: input.name,
          avatar: input.avatar,
          role: input.role,
          instructions: input.instructions,
          providerId: input.providerId,
          model: input.model,
          autonomy: input.autonomy ?? defaultAutonomyFor(input.computer.kind),
          computerId,
          agentCommand: manifest.start === null ? input.agentCommand : null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        };
        const computer = store.transaction(() => {
          const record = computers.create({
            id: computerId,
            botId,
            kind: input.computer.kind,
            localPath,
            image: null,
            now,
          });
          store.insertBot(bot);
          return record;
        });
        events.emit('computer.changed', { computer: toPublicComputer(computer) });
        this.#emitBot(bot);
        this.#firstRun((s) =>
          s.steps.bot === 'pending' ? { ...s, steps: { ...s.steps, bot: 'done' } } : s,
        );
        return bot;
      },
      'bots.update': async ({ botId, patch }) => {
        const current = this.#bot(botId);
        const next: Bot = { ...current, updatedAt: Date.now() };
        for (const [key, value] of Object.entries(patch)) {
          if (value !== undefined) Object.assign(next, { [key]: value });
        }
        const providerChanged =
          next.providerId !== current.providerId ||
          JSON.stringify(next.agentCommand) !== JSON.stringify(current.agentCommand);
        if (providerChanged) {
          const manifest = this.#providers.get(next.providerId);
          this.#providers.assertSupports(
            manifest,
            this.#s.computers.record(current.computerId).kind,
          );
          if (manifest.start === null && next.agentCommand === null) {
            throw new KozmoError('VALIDATION', 'Give the command that starts this agent.');
          }
          if (manifest.start !== null) next.agentCommand = null;
          await this.#s.agents.closeBot(botId);
          for (const conversation of this.#s.store.listConversations(botId, true)) {
            if (conversation.agentSessionId !== null) {
              const updated = { ...conversation, agentSessionId: null };
              this.#s.store.updateConversation(updated);
              this.#emitConversation(updated);
            }
          }
        }
        this.#s.store.updateBot(next);
        this.#emitBot(next);
        return next;
      },
      'bots.archive': async ({ botId }) => {
        const bot = this.#bot(botId);
        await this.#s.agents.closeBot(botId);
        await this.#s.computers.get(bot.computerId).stop();
        const next = { ...bot, archivedAt: Date.now(), updatedAt: Date.now() };
        this.#s.store.updateBot(next);
        this.#emitBot(next);
        return next;
      },
      'bots.restore': ({ botId }) => {
        const bot = this.#bot(botId);
        const next = { ...bot, archivedAt: null, updatedAt: Date.now() };
        this.#s.store.updateBot(next);
        this.#emitBot(next);
        return next;
      },
      'bots.delete': async ({ botId, eraseFiles }) => {
        const bot = this.#bot(botId);
        const { store, computers, agents } = this.#s;
        await agents.closeBot(botId);
        for (const [id, entry] of this.#terminals) {
          if (entry.computerId === bot.computerId) {
            entry.terminal.close();
            this.#terminals.delete(id);
          }
        }
        await computers.get(bot.computerId).destroy({ eraseHome: eraseFiles });
        computers.forget(bot.computerId);
        store.transaction(() => {
          store.deleteBot(botId);
          store.deleteComputer(bot.computerId);
        });
        events.emit('bot.removed', { botId });
        events.emit('computer.removed', { computerId: bot.computerId });
        return null;
      },
      'bots.activity': () => this.#s.agents.activities(this.#s.store.listBots(true)),
      'bots.memory.read': async ({ botId }) => {
        const bot = this.#bot(botId);
        const computer = await this.#computerFor(bot.computerId);
        try {
          const read = await computer.files.read(memoryPath(computer.homePath), {
            maxBytes: 1_000_000,
          });
          return { text: Buffer.from(read.data).toString('utf8') };
        } catch (error) {
          if (error instanceof KozmoError && error.code === 'FILE_NOT_FOUND') return { text: '' };
          throw error;
        }
      },
      'bots.memory.write': async ({ botId, text }) => {
        const bot = this.#bot(botId);
        const computer = await this.#computerFor(bot.computerId);
        await computer.files.write(memoryPath(computer.homePath), text);
        return null;
      },

      // Conversations
      'conversations.list': ({ botId, includeArchived }) => {
        this.#bot(botId);
        return this.#s.store.listConversations(botId, includeArchived);
      },
      'conversations.get': ({ conversationId }) => this.#conversation(conversationId),
      'conversations.create': ({ botId, title }) => {
        const bot = this.#bot(botId);
        if (bot.archivedAt !== null) throw new KozmoError('BOT_ARCHIVED');
        const now = Date.now();
        const conversation: Conversation = {
          id: randomUUID(),
          botId,
          title: title ?? 'New conversation',
          titleIsCustom: title !== null,
          agentSessionId: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        };
        this.#s.store.insertConversation(conversation);
        this.#emitConversation(conversation);
        return conversation;
      },
      'conversations.rename': ({ conversationId, title }) => {
        const next = {
          ...this.#conversation(conversationId),
          title,
          titleIsCustom: true,
          updatedAt: Date.now(),
        };
        this.#s.store.updateConversation(next);
        this.#emitConversation(next);
        return next;
      },
      'conversations.archive': async ({ conversationId }) => {
        this.#conversation(conversationId);
        await this.#s.agents.closeConversation(conversationId);
        const next = { ...this.#conversation(conversationId), archivedAt: Date.now() };
        this.#s.store.updateConversation(next);
        this.#emitConversation(next);
        return next;
      },
      'conversations.restore': ({ conversationId }) => {
        const next = { ...this.#conversation(conversationId), archivedAt: null };
        this.#s.store.updateConversation(next);
        this.#emitConversation(next);
        return next;
      },
      'conversations.delete': async ({ conversationId }) => {
        const conversation = this.#conversation(conversationId);
        await this.#s.agents.closeConversation(conversationId);
        this.#s.batcher.flush(conversationId);
        this.#s.store.deleteConversation(conversationId);
        events.emit('conversation.removed', { conversationId, botId: conversation.botId });
        return null;
      },
      'conversations.items': ({ conversationId, beforeSeq, limit }) => {
        this.#conversation(conversationId);
        return this.#s.store.listItems(conversationId, beforeSeq, limit);
      },
      'conversations.turns': ({ conversationId }) => {
        this.#conversation(conversationId);
        return this.#s.store.listTurns(conversationId);
      },
      'conversations.send': ({ conversationId, text }) => this.#s.agents.send(conversationId, text),
      'conversations.cancel': async ({ conversationId }) => {
        await this.#s.agents.cancel(conversationId);
        return null;
      },

      // Approvals
      'approvals.list': () => this.#s.agents.pendingApprovals(),
      'approvals.respond': ({ approvalId, optionId }) =>
        this.#s.agents.respond(approvalId, optionId),

      // Computers
      'computers.engine': () => detectEngine(),
      'computers.list': () => this.#s.store.listComputers().map(toPublicComputer),
      'computers.get': ({ computerId }) => toPublicComputer(this.#s.computers.record(computerId)),
      'computers.start': async ({ computerId }) => {
        await this.#s.computers.get(computerId).start();
        return toPublicComputer(this.#s.computers.record(computerId));
      },
      'computers.stop': async ({ computerId }) => {
        const record = this.#s.computers.record(computerId);
        await this.#s.agents.closeBot(record.botId);
        await this.#s.computers.get(computerId).stop();
        return toPublicComputer(this.#s.computers.record(computerId));
      },
      'computers.reset': async ({ computerId }) => {
        const record = this.#s.computers.record(computerId);
        await this.#s.agents.closeBot(record.botId);
        await this.#s.computers.get(computerId).stop();
        return toPublicComputer(this.#s.computers.record(computerId));
      },
      'computers.erase': async ({ computerId }) => {
        const record = this.#s.computers.record(computerId);
        await this.#s.agents.closeBot(record.botId);
        await this.#s.computers.get(computerId).destroy({ eraseHome: true });
        this.#s.computers.forget(computerId);
        for (const conversation of this.#s.store.listConversations(record.botId, true)) {
          if (conversation.agentSessionId !== null) {
            const updated = { ...conversation, agentSessionId: null };
            this.#s.store.updateConversation(updated);
            this.#emitConversation(updated);
          }
        }
        return toPublicComputer(this.#s.computers.record(computerId));
      },
      'computers.stats': async ({ computerId }) => this.#s.computers.get(computerId).stats(),
      'computers.shareFolder': async ({ computerId, name, readOnly }) => {
        const record = this.#s.computers.record(computerId);
        if (record.kind === 'local') {
          throw new KozmoError(
            'VALIDATION',
            'A local computer already works on this machine; there is nothing to share.',
          );
        }
        if (record.sharedFolders.some((f) => f.name === name)) throw new KozmoError('FILE_EXISTS');
        const picked = await platform.pickFolder('Share a folder');
        if (picked === null) return null;
        const next = {
          ...record,
          sharedFolders: [...record.sharedFolders, { name, hostPath: picked, readOnly }],
        };
        this.#s.computers.update(next);
        return toPublicComputer(next);
      },
      'computers.unshareFolder': ({ computerId, name }) => {
        const record = this.#s.computers.record(computerId);
        const next = {
          ...record,
          sharedFolders: record.sharedFolders.filter((f) => f.name !== name),
        };
        this.#s.computers.update(next);
        return toPublicComputer(next);
      },
      'computers.files.list': async ({ computerId, path: p }) =>
        (await this.#computerFor(computerId)).files.list(p),
      'computers.files.read': async ({ computerId, path: p, maxBytes }) => {
        const computer = await this.#computerFor(computerId);
        const read = await computer.files.read(p, { maxBytes });
        const buffer = Buffer.from(read.data);
        const text = buffer.toString('utf8');
        // Valid UTF-8 round-trips; anything else is sent as base64.
        const isText = Buffer.from(text, 'utf8').equals(buffer);
        return {
          path: p,
          encoding: isText ? ('text' as const) : ('base64' as const),
          content: isText ? text : buffer.toString('base64'),
          sizeBytes: read.sizeBytes,
          truncated: read.truncated,
        };
      },
      'computers.files.write': async ({ computerId, path: p, text }) => {
        await (await this.#computerFor(computerId)).files.write(p, text);
        return null;
      },
      'computers.files.mkdir': async ({ computerId, path: p }) => {
        await (await this.#computerFor(computerId)).files.mkdir(p);
        return null;
      },
      'computers.files.rename': async ({ computerId, path: p, newName }) => {
        await (await this.#computerFor(computerId)).files.rename(p, newName);
        return null;
      },
      'computers.files.remove': async ({ computerId, path: p }) => {
        await (await this.#computerFor(computerId)).files.remove(p);
        return null;
      },
      'computers.files.upload': async ({ computerId, directory }) => {
        const computer = await this.#computerFor(computerId);
        const picked = await platform.pickFilesToUpload();
        const written: string[] = [];
        for (const hostPath of picked)
          written.push(await computer.files.upload(hostPath, directory));
        return written;
      },
      'computers.files.download': async ({ computerId, path: p }) => {
        const computer = await this.#computerFor(computerId);
        await computer.files.stat(p);
        const target = await platform.pickSaveLocation(computerPathBase(p) || 'download');
        if (target === null) return { saved: false };
        await computer.files.download(p, target);
        return { saved: true };
      },
      'computers.openTerminal': async ({ computerId, cols, rows }) => {
        const computer = this.#s.computers.get(computerId);
        await computer.start();
        const terminal = await computer.openTerminal({ cols, rows });
        const id = randomUUID();
        this.#terminals.set(id, { terminal, computerId });
        terminal.onData((data) => events.emit('terminal.data', { terminalId: id, data }));
        terminal.onExit((exitCode) => {
          this.#terminals.delete(id);
          events.emit('terminal.exit', { terminalId: id, exitCode });
        });
        return { id, computerId, tty: terminal.tty, state: 'open' as const, exitCode: null };
      },
      'terminals.write': ({ terminalId, data }) => {
        this.#terminal(terminalId).write(data);
        return null;
      },
      'terminals.resize': ({ terminalId, cols, rows }) => {
        this.#terminal(terminalId).resize(cols, rows);
        return null;
      },
      'terminals.close': ({ terminalId }) => {
        this.#terminal(terminalId).close();
        return null;
      },
    };
  }
}

function memoryPath(home: string): string {
  return `${home.replace(/\/$/, '')}/MEMORY.md`;
}
