import { randomUUID } from 'node:crypto';
import {
  accessSync,
  constants as fsConstants,
  promises as fs,
  mkdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import os, { homedir } from 'node:os';
import path from 'node:path';
import type { CallName } from '../shared/api';
import { KozmoError, describeError, type UserError } from '../shared/errors';
import type { CallHandlers, EventSink } from '../shared/ipc';
import type {
  AppInfo,
  Bot,
  Command,
  Conversation,
  FirstRunState,
  ModelInfo,
  ModelPrice,
  WindowState,
} from '../shared/model';
import { ItemBatcher, realScheduler, type Scheduler } from './agents/batcher';
import { AgentManager, defaultTimeouts, type AgentTimeouts } from './agents/manager';
import { ConnectionService } from './connections/service';
import type { Computer, ComputerTerminal } from './computers/computer';
import {
  AUTH_MOUNT_ROOT,
  EngineNames,
  defaultLimits,
  type ResourceLimits,
} from './computers/container/spec';
import { socketDirs } from './computers/container/computer';
import { ToolsVolume } from './computers/container/tools';
import {
  engineCandidates,
  type DiscoveryEnvironment,
  type DiscoveryResult,
} from './computers/engine/discovery';
import { EngineService, hostEnvironment } from './computers/engine/service';
import { computerPathBase, isInside } from './computers/paths';
import { execHost } from './computers/process';
import { ComputerRegistry, toPublicComputer } from './computers/registry';
import { ProviderRegistry, autonomySetup, defaultAutonomy, signInSpec } from './providers';
import { isSafeExternalUrl } from './security';
import { DESKTOP_DISPLAY, DesktopService } from './computers/desktop';
import { TeamService } from './team/service';
import { listPrices, modelOf, normaliseModel, summarise } from './usage';
import { Database } from './storage/database';
import { Store } from './storage/store';

/** What the core needs from the desktop shell. Electron implements it; tests fake it. */
export interface Platform {
  isDevelopment: boolean;
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  openExternal(url: string): Promise<void>;
  /** Puts text on the system clipboard. */
  copyText(text: string): Promise<void>;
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
  /** The OS keychain (Electron `safeStorage`), or a key file where the desktop has none. */
  secrets: {
    isAvailable(): Promise<boolean>;
    storage(): Promise<'keychain' | 'file'>;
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
  /** The `computer/` folder (bootstrap and pinned versions) shipped with the app. */
  computerDir: string;
  /** Prefix of every engine object Kozmo creates ("kozmo-"; tests use "kozmo-test-"). */
  enginePrefix?: string;
  /** Engine discovery overrides (tests). */
  discoveryEnvironment?: () => DiscoveryEnvironment;
  discover?: (
    environment: DiscoveryEnvironment,
    explicit: string | null,
  ) => Promise<DiscoveryResult>;
  /** Finds a program on this machine's PATH (local agents); defaults to a real PATH search. */
  findProgram?: (name: string) => string | null;
  /** Resource limits of container computers; defaults from this machine's size. */
  containerLimits?: ResourceLimits;
  /** How often idle computers are looked for (default one minute). */
  idleSweepMs?: number;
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
  'system.copyText',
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
  engine: EngineService;
  connections: ConnectionService;
  names: EngineNames;
  tools: ToolsVolume;
  team: TeamService;
  desktops: DesktopService;
}

/** Finds an executable on this machine's PATH, the way a shell would. */
export function findProgramOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const folders = (env['PATH'] ?? env['Path'] ?? '').split(path.delimiter).filter(Boolean);
  const extensions =
    process.platform === 'win32' ? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const folder of folders) {
    for (const extension of extensions) {
      const candidate = path.join(folder, name + extension.toLowerCase());
      try {
        if (!statSync(candidate).isFile()) continue;
        if (process.platform !== 'win32') accessSync(candidate, fsConstants.X_OK);
        return candidate;
      } catch {
        // Not here.
      }
    }
  }
  return null;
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
  /** Models agents reported, per provider (refines the manifests' lists). */
  readonly #seenModels = new Map<string, ModelInfo[]>();
  #idleTimer: NodeJS.Timeout | null = null;

  constructor(options: CoreOptions) {
    this.#options = options;
    this.#providers = new ProviderRegistry({
      includeDevelopment: options.includeDevelopmentProviders,
      findProgram: options.findProgram ?? ((name) => findProgramOnPath(name)),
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
    const instanceId = randomUUID().replace(/-/g, '').slice(0, 16);
    const names = new EngineNames(
      this.#options.enginePrefix ?? 'kozmo-',
      store.installationId(() => randomUUID()),
    );
    const limits = this.#options.containerLimits ?? defaultLimits(os.totalmem(), os.cpus().length);
    let computers: ComputerRegistry | null = null;
    const engine = new EngineService({
      environment: this.#options.discoveryEnvironment ?? hostEnvironment,
      explicitEndpoint: () => store.getSettings().engineEndpoint,
      discover: this.#options.discover,
      log,
      onChange: (status) => {
        events.emit('engine.changed', { status });
        const connection = engine.current();
        if (status.state === 'found' && connection && computers) {
          tools.invalidate();
          void computers.reconcile(connection, log);
        }
      },
    } as ConstructorParameters<typeof EngineService>[0]);
    const tools = new ToolsVolume({
      computerDir: this.#options.computerDir,
      names,
      instanceId,
      limits,
      log,
    });
    const hostUser =
      typeof process.getuid === 'function' && typeof process.getgid === 'function'
        ? { uid: process.getuid(), gid: process.getgid() }
        : null;
    computers = new ComputerRegistry(store, events, path.join(dataDir, 'computers'), {
      context: {
        engine,
        tools,
        names,
        instanceId,
        hostUser,
        log,
        hiddenHostPaths: () => this.#hiddenHostPaths(store.getSettings().engineEndpoint),
      },
      config: (record) => {
        const bot = store.getBot(record.botId);
        const manifest = bot
          ? this.#providers.list().find((p) => p.id === bot.providerId)
          : undefined;
        const subscription = manifest ? signInSpec(manifest, 'subscription') : null;
        return {
          image: record.image ?? tools.baseImage,
          sharedFolders: record.sharedFolders,
          // Only the bot's own provider's auth volume, never another provider's.
          authVolumes:
            manifest && subscription?.delivery.kind === 'shared-file'
              ? [{ volume: names.auth(manifest.id), target: `${AUTH_MOUNT_ROOT}/${manifest.id}` }]
              : [],
          limits,
        };
      },
    });
    const registry = computers;
    const batcher = new ItemBatcher(
      {
        persist: (items) => store.saveItems(items, Date.now()),
        deliver: (conversationId, changes) =>
          events.emit('item.upsert', { conversationId, changes }),
      },
      this.#options.scheduler ?? realScheduler,
    );
    let agentsRef: AgentManager | null = null;
    const connections = new ConnectionService({
      store,
      providers: this.#providers,
      events,
      secrets: this.#options.platform.secrets,
      engine,
      tools,
      names,
      instanceId,
      limits,
      computers: registry,
      closeProviderAgents: async (providerId) => {
        const agents = agentsRef;
        if (!agents) return;
        for (const bot of store.listBots(true).filter((b) => b.providerId === providerId)) {
          await agents.closeBot(bot.id);
        }
      },
      runLocalCheck: (command: Command) =>
        execHost(
          {
            command: command.command,
            args: command.args,
            cwd: homedir(),
            env: { ...process.env, ...command.env },
          },
          { timeoutMs: 30_000 },
        ).then((r) => r.exitCode === 0),
      nodeExecutable: this.#options.nodeExecutable,
      fakeAgentPath: this.#options.fakeAgentPath,
      newId: randomUUID,
      now: Date.now,
      log,
    });
    const agents = new AgentManager({
      store,
      events,
      computers: registry,
      providers: this.#providers,
      batcher,
      timeouts: { ...defaultTimeouts, ...this.#options.timeouts },
      prepareAgent: async (bot, computer) => {
        const preparation = await connections.prepareAgent(bot, computer);
        // The `kozmo` command and its bridge, for reaching the team from the computer.
        const teamEnv = await team.prepare(bot, computer);
        // Programs with a window that the bot starts show on its computer's screen.
        const display = computer.kind === 'container' ? { DISPLAY: DESKTOP_DISPLAY } : {};
        return { ...preparation, env: { ...display, ...teamEnv, ...preparation.env } };
      },
      teamBrief: (bot, computer) =>
        computer.kind === 'container'
          ? `${team.brief(bot)}\nYour computer has a graphical screen (display ${DESKTOP_DISPLAY}) that the person can turn on, watch and use. Programs with a window, such as \`chromium\`, show there once it is on; if a program cannot open the display, ask the person to turn the screen on.`
          : team.brief(bot),
      onTurnFinished: (turn) => team.turnFinished(turn),
      onTurnSucceeded: (bot, computer) => {
        connections.markVerified(bot.providerId);
        void connections
          .keepRenewedCredential(bot, computer)
          .catch((error: unknown) =>
            log(`Could not keep ${bot.name}'s renewed sign-in: ${describeError(error)}`),
          );
      },
      onModels: (providerId, models) => this.#seenModels.set(providerId, models),
      clientVersion: this.#options.platform.appVersion,
      newId: randomUUID,
      now: Date.now,
      log,
    });
    agentsRef = agents;
    const team: TeamService = new TeamService({
      store,
      events,
      agents,
      computer: (computerId) => registry.get(computerId),
      computerKind: (computerId) => registry.record(computerId).kind,
      createBot: (input) => this.handlers['bots.create'](input, undefined) as Bot,
      findProvider: (nameOrId) => {
        const wanted = nameOrId.trim().toLowerCase();
        const found = this.#providers
          .list()
          .find(
            (m) =>
              m.id === wanted ||
              m.name.toLowerCase() === wanted ||
              m.name.toLowerCase().replace(/\s+/g, '') === wanted.replace(/[\s-]+/g, ''),
          );
        return found ? { id: found.id, name: found.name } : null;
      },
      containerNode: '/opt/kozmo/bin/node',
      hostNode: this.#options.nodeExecutable,
      newId: randomUUID,
      now: Date.now,
      log,
    });
    agents.recoverInterruptedTurns();
    team.start();
    if (registry.hasContainerComputers()) {
      engine.watch(true);
      void engine.check();
    }
    this.#idleTimer = setInterval(
      () => void this.stopIdleComputers(),
      this.#options.idleSweepMs ?? 60_000,
    );
    this.#idleTimer.unref();
    const desktops = new DesktopService({
      events,
      computer: (computerId) => registry.get(computerId),
      node: '/opt/kozmo/bin/node',
      newId: randomUUID,
      log,
    });
    return {
      store,
      computers: registry,
      agents,
      batcher,
      engine,
      connections,
      names,
      tools,
      team,
      desktops,
    };
  }

  /**
   * Real paths of this machine no bot may see through a shared folder: Kozmo's own data (its
   * database, other bots' local folders) and every folder that holds a container engine socket
   * Kozmo knows of (any of them gives control of this machine).
   */
  #hiddenHostPaths(explicitEndpoint: string | null): string[] {
    const hidden = new Set<string>();
    try {
      hidden.add(realpathSync(this.#options.dataDir));
    } catch {
      hidden.add(path.resolve(this.#options.dataDir));
    }
    const environment = (this.#options.discoveryEnvironment ?? hostEnvironment)();
    for (const candidate of engineCandidates(environment, explicitEndpoint).candidates) {
      if (candidate.endpoint.kind === 'unix')
        for (const dir of socketDirs(candidate.endpoint.path)) hidden.add(dir);
    }
    return [...hidden];
  }

  /**
   * Stops container computers nobody used for the idle time in the settings. Runs on a timer;
   * `now` lets tests look at the computers as if that time had passed.
   */
  async stopIdleComputers(now = Date.now()): Promise<void> {
    const services = this.#services;
    if (!services) return;
    const minutes = services.store.getSettings().computerIdleStopMinutes;
    if (minutes === null) return;
    const limit = now - minutes * 60_000;
    // A computer with a terminal open or its screen on is in use.
    const busyComputers = new Set([
      ...[...this.#terminals.values()].map((t) => t.computerId),
      ...services.desktops.activeComputers(),
    ]);
    for (const record of services.store.listComputers()) {
      if (record.kind !== 'container' || record.state !== 'running' || busyComputers.has(record.id))
        continue;
      const computer = services.computers.get(record.id);
      if (computer.lastActivityAt() > limit) continue;
      try {
        // The agent manager checks that no turn runs and claims the bot in one step.
        const stopped = await services.agents.stopIdleBot(record.botId, () => computer.stop());
        if (stopped) this.#options.log(`Stopped idle computer ${record.id}`);
      } catch (error) {
        this.#options.log(`Could not stop idle computer ${record.id}: ${describeError(error)}`);
      }
    }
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
    if (this.#idleTimer) clearInterval(this.#idleTimer);
    this.#idleTimer = null;
    for (const { terminal } of this.#terminals.values()) terminal.close();
    this.#terminals.clear();
    services.team.stop();
    services.desktops.shutdown();
    await services.connections.shutdown();
    await services.agents.shutdown();
    // A preparation in progress ends now rather than holding the quit (and running on after it).
    await services.tools.close();
    const settings = services.store.getSettings();
    if (!settings.keepComputersRunningOnQuit) await services.computers.stopAll();
    else await services.computers.releaseAll();
    services.engine.close();
    services.batcher.flushAll();
    services.store.db.close();
  }

  /** The team service (tests drive a bot's `kozmo` command through it). */
  team(): TeamService {
    return this.#s.team;
  }

  /** The live computer behind a computer id (integration tests and diagnostics). */
  liveComputer(computerId: string): Computer {
    return this.#s.computers.get(computerId);
  }

  /** The container of a running sign-in (integration tests). */
  #prices(): ModelPrice[] {
    const seen = new Set<string>();
    for (const row of this.#s.store.listUsage(null)) {
      const model = modelOf(row.usage);
      if (model && (row.usage?.inputTokens != null || row.usage?.outputTokens != null))
        seen.add(model);
    }
    return listPrices([...seen], this.#s.store.getSettings().prices);
  }

  signInContainerName(signInId: string): string | null {
    return this.#s.connections.signInContainerName(signInId);
  }

  /** The engine objects' names (tests). */
  get engineNames(): EngineNames | null {
    return this.#services?.names ?? null;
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

  #closeTerminalsOf(computerId: string): void {
    for (const [id, entry] of this.#terminals) {
      if (entry.computerId === computerId) {
        entry.terminal.close();
        this.#terminals.delete(id);
      }
    }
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
      'app.info': async () => ({
        name: 'Kozmo',
        secretStorage: await platform.secrets.storage().catch(() => 'keychain' as const),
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

      'usage.summary': ({ days }) => {
        const since = days === null ? null : startOfDay(Date.now()) - (days - 1) * 86_400_000;
        return summarise(this.#s.store.listUsage(since), this.#s.store.getSettings().prices, since);
      },
      'usage.prices': () => this.#prices(),
      'usage.setPrice': ({ model, price }) => {
        const settings = this.#s.store.getSettings();
        const id = normaliseModel(model);
        const prices = Object.fromEntries(
          Object.entries(settings.prices).filter(([key]) => key !== id),
        );
        if (price !== null) prices[id] = price;
        const next = { ...settings, prices };
        this.#s.store.saveSettings(next);
        events.emit('settings.changed', { settings: next });
        return this.#prices();
      },
      'system.copyText': async ({ text }) => {
        await platform.copyText(text);
        return null;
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
      'providers.models': ({ providerId }) => {
        const manifest = this.#providers.get(providerId);
        const seen = this.#seenModels.get(providerId) ?? [];
        const known = new Set(seen.map((m) => m.id));
        return [...seen, ...manifest.models.filter((m) => !known.has(m.id))].map((m) => ({ ...m }));
      },
      'connections.list': () => this.#s.connections.list(),
      'connections.check': ({ providerId }) => this.#s.connections.check(providerId),
      'connections.setApiKey': ({ providerId, apiKey }) =>
        this.#s.connections.setApiKey(providerId, apiKey),
      'connections.setSubscriptionToken': ({ providerId, token }) =>
        this.#s.connections.setSubscriptionToken(providerId, token),
      'connections.disconnect': ({ providerId }) => this.#s.connections.disconnect(providerId),
      'connections.signIn.start': ({ providerId, method, cols, rows }) =>
        this.#s.connections.startSignIn(providerId, method, { cols, rows }),
      'connections.signIn.input': ({ signInId, data }) => {
        this.#s.connections.signInInput(signInId, data);
        return null;
      },
      'connections.signIn.resize': ({ signInId, cols, rows }) => {
        this.#s.connections.signInResize(signInId, { cols, rows });
        return null;
      },
      'connections.signIn.submitCode': ({ signInId, code }) => {
        this.#s.connections.signInSubmitCode(signInId, code);
        return null;
      },
      'connections.signIn.cancel': ({ signInId }) => {
        this.#s.connections.cancelSignIn(signInId);
        return null;
      },

      // Bots
      'bots.list': ({ includeArchived }) => this.#s.store.listBots(includeArchived),
      'bots.get': ({ botId }) => this.#bot(botId),
      'bots.reorder': ({ botIds }) => {
        const { store } = this.#s;
        if (new Set(botIds).size !== botIds.length)
          throw new KozmoError('VALIDATION', 'A bot appears twice in the order.');
        const all = store.listBots(true);
        const known = new Set(all.map((b) => b.id));
        if (botIds.some((id) => !known.has(id))) throw new KozmoError('NOT_FOUND');
        const listed = new Set(botIds);
        const order = [...botIds, ...all.filter((b) => !listed.has(b.id)).map((b) => b.id)];
        const changed = all.filter((b) => b.position !== order.indexOf(b.id));
        store.transaction(() =>
          store.setBotPositions(new Map(changed.map((b) => [b.id, order.indexOf(b.id)]))),
        );
        for (const bot of changed) this.#emitBot({ ...bot, position: order.indexOf(bot.id) });
        return store.listBots(false);
      },
      'bots.create': (input) => {
        const { store, computers } = this.#s;
        const manifest = this.#providers.get(input.providerId);
        this.#providers.assertSupports(manifest, input.computer.kind);
        const autonomy = input.autonomy ?? defaultAutonomy(manifest, input.computer.kind);
        autonomySetup(manifest, input.computer.kind, autonomy);
        if (manifest.start === null && input.agentCommand === null) {
          throw new KozmoError('VALIDATION', 'Give the command that starts this agent.');
        }
        let localPath: string | null = null;
        if (input.computer.kind === 'local' && input.computer.folderToken !== null) {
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
          autonomy,
          computerId,
          agentCommand: manifest.start === null ? input.agentCommand : null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          position: store.nextBotPosition(),
        };
        const computer = store.transaction(() => {
          const record = computers.create({
            id: computerId,
            botId,
            kind: input.computer.kind,
            localPath,
            image: input.computer.kind === 'container' ? input.computer.image : null,
            now,
          });
          store.insertBot(bot);
          return record;
        });
        events.emit('computer.changed', { computer: toPublicComputer(computer) });
        this.#emitBot(bot);
        if (computer.kind === 'container') {
          this.#s.engine.watch(true);
          void this.#s.engine.check();
        }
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
        const kind = this.#s.computers.record(current.computerId).kind;
        if (providerChanged || next.autonomy !== current.autonomy) {
          const manifest = this.#providers.get(next.providerId);
          if (
            providerChanged &&
            patch.autonomy === undefined &&
            !manifest.computerKinds.includes(kind)
          ) {
            this.#providers.assertSupports(manifest, kind);
          }
          if (
            providerChanged &&
            patch.autonomy === undefined &&
            !manifest.runtimes?.[kind]?.autonomy.some((a) => a.level === next.autonomy) &&
            manifest.runtimes !== null
          ) {
            next.autonomy = defaultAutonomy(manifest, kind);
          }
          autonomySetup(manifest, kind, next.autonomy);
        }
        const sessionChanged =
          next.autonomy !== current.autonomy ||
          next.model !== current.model ||
          next.instructions !== current.instructions ||
          next.name !== current.name ||
          next.role !== current.role;
        if (sessionChanged && !providerChanged) {
          // The brief, the model and the session mode are given when a session starts or loads:
          // restart the bot's agents so the next message uses the new ones.
          await this.#s.agents.closeBot(botId);
        }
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
          if (next.providerId !== current.providerId && kind === 'container') {
            // The old provider's sign-in must not stay within reach of the new provider's agent:
            // remove what Kozmo put in the home, and stop the computer so it is recreated
            // without the old provider's auth volume at its next start.
            await this.#s.connections.forgetBotCredentials(current.providerId, current.computerId);
            this.#closeTerminalsOf(current.computerId);
            await this.#s.computers.get(current.computerId).stop();
          }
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
        try {
          await this.#s.computers.get(bot.computerId).stop();
        } catch (error) {
          // A computer whose engine is gone is not running anyway.
          if (!(error instanceof KozmoError && error.code === 'ENGINE_MISSING')) throw error;
        }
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
        try {
          await computers.get(bot.computerId).destroy({ eraseHome: eraseFiles });
        } catch (error) {
          // Without its engine the container cannot be removed now; Kozmo removes what is left
          // of deleted computers the next time it finds the engine.
          if (!(error instanceof KozmoError && error.code === 'ENGINE_MISSING')) throw error;
          this.#options.log(
            `Deleted bot ${botId} while its engine was missing: ${describeError(error)}`,
          );
        }
        this.#s.desktops.forget(bot.computerId);
        computers.forget(bot.computerId);
        store.transaction(() => {
          store.deleteBot(botId);
          store.deleteComputer(bot.computerId);
        });
        events.emit('bot.removed', { botId });
        events.emit('computer.removed', { computerId: bot.computerId });
        // A team without its chief has none until the person names another.
        const settings = store.getSettings();
        if (settings.chiefBotId === botId) {
          const next = { ...settings, chiefBotId: null };
          store.saveSettings(next);
          events.emit('settings.changed', { settings: next });
        }
        return null;
      },
      'bots.setChief': ({ botId }) => {
        if (botId !== null && this.#bot(botId).archivedAt !== null)
          throw new KozmoError('BOT_ARCHIVED');
        const next = { ...this.#s.store.getSettings(), chiefBotId: botId };
        this.#s.store.saveSettings(next);
        events.emit('settings.changed', { settings: next });
        return next;
      },

      // Routines
      'routines.list': ({ botId }) => this.#s.team.listRoutines(botId),
      'routines.create': (input) => this.#s.team.createRoutine({ ...input, createdByBotId: null }),
      'routines.update': ({ routineId, patch }) => {
        const clean: Parameters<TeamService['updateRoutine']>[1] = {};
        if (patch.name !== undefined) clean.name = patch.name;
        if (patch.prompt !== undefined) clean.prompt = patch.prompt;
        if (patch.schedule !== undefined) clean.schedule = patch.schedule;
        if (patch.enabled !== undefined) clean.enabled = patch.enabled;
        return this.#s.team.updateRoutine(routineId, clean);
      },
      'routines.delete': ({ routineId }) => {
        this.#s.team.deleteRoutine(routineId);
        return null;
      },
      'routines.run': ({ routineId }) => this.#s.team.runRoutine(routineId, 'person'),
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
          origin: null,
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
      'computers.engine': () => this.#s.engine.check(),
      'computers.list': () => this.#s.store.listComputers().map(toPublicComputer),
      'computers.get': ({ computerId }) => toPublicComputer(this.#s.computers.record(computerId)),
      'computers.start': async ({ computerId }) => {
        await this.#s.computers.get(computerId).start();
        return toPublicComputer(this.#s.computers.record(computerId));
      },
      'computers.stop': async ({ computerId }) => {
        const record = this.#s.computers.record(computerId);
        await this.#s.agents.closeBot(record.botId);
        this.#s.desktops.stop(computerId);
        await this.#s.computers.get(computerId).stop();
        return toPublicComputer(this.#s.computers.record(computerId));
      },
      'computers.reset': async ({ computerId }) => {
        const record = this.#s.computers.record(computerId);
        await this.#s.agents.closeBot(record.botId);
        this.#closeTerminalsOf(computerId);
        this.#s.desktops.forget(computerId);
        if (record.kind === 'local') {
          await this.#s.computers.get(computerId).stop();
          return toPublicComputer(this.#s.computers.record(computerId));
        }
        await this.#s.computers.get(computerId).destroy({ eraseHome: false });
        this.#s.computers.forget(computerId);
        await this.#s.computers.get(computerId).ensure();
        return toPublicComputer(this.#s.computers.record(computerId));
      },
      'computers.erase': async ({ computerId }) => {
        const record = this.#s.computers.record(computerId);
        await this.#s.agents.closeBot(record.botId);
        this.#closeTerminalsOf(computerId);
        this.#s.desktops.forget(computerId);
        await this.#s.computers.get(computerId).destroy({ eraseHome: true });
        this.#s.computers.forget(computerId);
        for (const conversation of this.#s.store.listConversations(record.botId, true)) {
          if (conversation.agentSessionId !== null) {
            const updated = { ...conversation, agentSessionId: null };
            this.#s.store.updateConversation(updated);
            this.#emitConversation(updated);
          }
        }
        await this.#s.computers.get(computerId).ensure();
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
        // The real path: every start checks the folder still resolves to exactly this.
        const hostPath = await fs.realpath(picked).catch(() => null);
        const stat = hostPath === null ? null : await fs.stat(hostPath).catch(() => null);
        if (hostPath === null || !stat?.isDirectory())
          throw new KozmoError('FILE_NOT_FOUND', 'That folder cannot be shared.');
        const engine = this.#s.engine.current();
        const hidden = [
          ...this.#hiddenHostPaths(this.#s.store.getSettings().engineEndpoint),
          ...(engine?.engine.endpoint.kind === 'unix'
            ? socketDirs(engine.engine.endpoint.path)
            : []),
        ];
        if (hidden.some((h) => isInside(h, hostPath)))
          throw new KozmoError(
            'FILE_NOT_FOUND',
            'Kozmo cannot share that folder: it holds Kozmo’s own data or the container engine.',
          );
        const next = {
          ...record,
          sharedFolders: [...record.sharedFolders, { name, hostPath, readOnly }],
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
      'computers.setSharedFolderReadOnly': ({ computerId, name, readOnly }) => {
        const record = this.#s.computers.record(computerId);
        if (!record.sharedFolders.some((f) => f.name === name))
          throw new KozmoError('NOT_FOUND', 'No folder is shared under this name.');
        const next = {
          ...record,
          sharedFolders: record.sharedFolders.map((f) =>
            f.name === name ? { ...f, readOnly } : f,
          ),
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
      'computers.desktop.status': ({ computerId }) => this.#s.desktops.status(computerId),
      'computers.desktop.start': ({ computerId }) => {
        this.#s.computers.record(computerId);
        return this.#s.desktops.start(computerId);
      },
      'computers.desktop.stop': ({ computerId }) => this.#s.desktops.stop(computerId),
      'computers.desktop.connect': ({ computerId }) => this.#s.desktops.connect(computerId),
      'computers.desktop.send': ({ connectionId, data }) => {
        this.#s.desktops.send(connectionId, data);
        return null;
      },
      'computers.desktop.disconnect': ({ connectionId }) => {
        this.#s.desktops.disconnect(connectionId);
        return null;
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

/** Midnight, local time, of the day `timestamp` falls in. */
function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}
