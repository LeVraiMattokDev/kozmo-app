import * as acp from '@agentclientprotocol/sdk';
import { z } from 'zod';
import {
  KozmoError,
  describeError,
  toUserError,
  type ErrorCode,
  type UserError,
} from '../../shared/errors';
import type { EventSink } from '../../shared/ipc';
import {
  isTurnFinished,
  type Approval,
  type ApprovalRequestItem,
  type Bot,
  type BotActivity,
  type BotActivityState,
  type Conversation,
  type Item,
  type MessageAuthor,
  type ModelInfo,
  type ProviderManifest,
  type StopReason,
  type Turn,
  type TurnState,
  type UserMessageItem,
} from '../../shared/model';
import type { Computer } from '../computers/computer';
import type { ComputerRegistry } from '../computers/registry';
import {
  instructionsFor,
  resolveAgentLaunch,
  type LaunchVariables,
  type ProviderRegistry,
} from '../providers';
import type { Store } from '../storage/store';
import type { ItemBatcher } from './batcher';
import { AgentConnection, withTimeout } from './connection';
import { automaticAllowOption, needsApproval } from './permissions';
import { ClientTerminals } from './terminals';
import { MAX_TITLE_CHARS, Transcript, mapPermissionKind, mapToolKind } from './transcript';

export interface AgentTimeouts {
  /** How long the agent may take to answer `initialize`. */
  initializeMs: number;
  /** How long `session/new` or `session/load` may take. */
  sessionMs: number;
  /** After `session/cancel`, how long before the process is killed. */
  cancelGraceMs: number;
  /** A running turn with no message from the agent for this long is failed. */
  inactivityMs: number;
}

export const defaultTimeouts: AgentTimeouts = {
  initializeMs: 60_000,
  sessionMs: 60_000,
  cancelGraceMs: 5_000,
  inactivityMs: 15 * 60_000,
};

export interface AgentManagerDeps {
  store: Store;
  events: EventSink;
  computers: ComputerRegistry;
  providers: ProviderRegistry;
  batcher: ItemBatcher;
  timeouts: AgentTimeouts;
  /**
   * Prepares a computer for a bot's agent and returns what its launch needs: `${…}` variables,
   * the credential environment (secrets), and whether to authenticate with an API key over ACP.
   * Credential files are put in place here.
   */
  prepareAgent: (bot: Bot, computer: Computer) => Promise<AgentPreparation>;
  /** What the bot is told about its team and the `kozmo` command, added to its brief. */
  teamBrief?: (bot: Bot, computer: Computer) => string | null;
  /** A turn ended, however it ended. */
  onTurnFinished?: (turn: Turn, botId: string) => void;
  /** A turn of this provider's agent completed: its credential works. */
  onTurnSucceeded?: (bot: Bot, computer: Computer) => void;
  /** Models an agent reported for a session (refines `providers.models`). */
  onModels?: (providerId: string, models: ModelInfo[]) => void;
  clientVersion: string;
  newId: () => string;
  now: () => number;
  log: (message: string) => void;
}

export interface AgentPreparation {
  variables: Omit<LaunchVariables, 'home'>;
  /** Secrets for the agent's environment. Never logged. */
  env: Record<string, string>;
  /** The connection is an API key and the agent wants ACP `authenticate` for it. */
  authenticateWithApiKey: boolean;
}

interface PendingApproval {
  approval: Approval;
  item: ApprovalRequestItem;
  resolve: (response: acp.RequestPermissionResponse) => void;
}

interface TurnRun {
  turn: Turn;
  botId: string;
  approvals: Map<string, PendingApproval>;
  cancelRequested: boolean;
  /** Set when Kozmo had to kill the agent: why, for the notice. */
  killedBecause: 'cancel-timeout' | 'inactivity' | 'shutdown' | null;
  cancelTimer: NodeJS.Timeout | null;
  inactivityTimer: NodeJS.Timeout | null;
  finished: boolean;
}

/** One conversation's live agent: process, ACP session and transcript. */
interface LiveConversation {
  conversationId: string;
  transcript: Transcript;
  connection: AgentConnection | null;
  sessionId: string | null;
  /** Session updates are dropped while `session/load` replays history Kozmo already has. */
  replaying: boolean;
  /** The session mode the bot's autonomy needs, set on every new and loaded session. */
  sessionMode: string | null;
  run: TurnRun | null;
}

/**
 * The SDK validates what the agent sends in requests and notifications, but passes results of
 * Kozmo's own requests through as they came. These check the fields Kozmo relies on.
 */
const knownStopReasons = [
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
  'cancelled',
] as const;
const tokenCount = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER)
  .nullish()
  .catch(null);
const PromptResultSchema = z.looseObject({
  stopReason: z.string(),
  /** Tokens of the turn, when the agent reports them (an unstable part of the protocol). */
  usage: z
    .looseObject({
      inputTokens: tokenCount,
      outputTokens: tokenCount,
      cachedReadTokens: tokenCount,
      cachedWriteTokens: tokenCount,
    })
    .nullish()
    .catch(null),
});
const NewSessionResultSchema = z.looseObject({ sessionId: z.string().min(1).max(500) });

function checkResult<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new KozmoError('AGENT_PROTOCOL', undefined, {
      detail: `Invalid ${what} result: ${parsed.error.message}`,
    });
  }
  return parsed.data;
}

const LOAD_HISTORY_MESSAGES = 30;
const LOAD_HISTORY_CHARS = 20_000;

/**
 * Runs conversations' turns against their bots' agents. Guarantees that every turn reaches a
 * terminal state: the agent finishes, is cancelled, crashes, hangs, breaks the protocol, or
 * the app quits.
 */
export class AgentManager {
  readonly #deps: AgentManagerDeps;
  readonly #live = new Map<string, LiveConversation>();
  readonly #activity = new Map<string, BotActivityState>();
  /** Bots whose idle computer is being stopped; settles when the stop is over, whatever its outcome. */
  readonly #idleStops = new Map<string, Promise<void>>();
  #shuttingDown = false;

  constructor(deps: AgentManagerDeps) {
    this.#deps = deps;
  }

  // --- Startup recovery ------------------------------------------------------------------------

  /**
   * Ends turns and approvals left open by a previous run that did not shut down cleanly.
   * Call once at start, before the interface loads.
   */
  recoverInterruptedTurns(): void {
    const { store } = this.#deps;
    for (const turn of store.listUnfinishedTurns()) {
      const transcript = this.#transcriptFor(turn.conversationId);
      transcript.beginTurn(turn.id);
      for (const item of store.listTurnItems(turn.id)) {
        if (item.type === 'approval-request' && item.state === 'pending') {
          transcript.updateApproval(item, 'cancelled', null);
        }
        if (item.type === 'tool-call' && (item.status === 'pending' || item.status === 'running')) {
          this.#deps.batcher.upsert({ ...item, status: 'failed' });
        }
      }
      transcript.notice(
        'warning',
        'Kozmo closed before the bot finished. Send a message to continue.',
        'APP_CLOSING',
      );
      this.#deps.batcher.flush(turn.conversationId);
      store.saveTurn({
        ...turn,
        state: 'cancelled',
        stopReason: 'cancelled',
        error: new KozmoError('APP_CLOSING', 'Kozmo closed before the bot finished.').toUserError(),
        endedAt: this.#deps.now(),
      });
    }
    for (const approval of store.listPendingApprovals()) {
      store.saveApproval({ ...approval, state: 'cancelled', decidedAt: this.#deps.now() });
    }
  }

  // --- Queries ---------------------------------------------------------------------------------

  activities(bots: readonly Bot[]): BotActivity[] {
    return bots.map((bot) => this.#activityOf(bot.id));
  }

  pendingApprovals(): Approval[] {
    const result: Approval[] = [];
    for (const live of this.#live.values()) {
      for (const pending of live.run?.approvals.values() ?? []) result.push(pending.approval);
    }
    return result.sort((a, b) => a.createdAt - b.createdAt);
  }

  isRunning(conversationId: string): boolean {
    const run = this.#live.get(conversationId)?.run;
    return run !== null && run !== undefined && !run.finished;
  }

  // --- Sending ---------------------------------------------------------------------------------

  /**
   * Starts a turn: records the message, then runs the agent in the background. Returns as soon
   * as the turn exists.
   */
  send(
    conversationId: string,
    text: string,
    author: MessageAuthor | null = null,
  ): { turn: Turn; item: UserMessageItem } {
    if (this.#shuttingDown) throw new KozmoError('APP_CLOSING');
    const { store } = this.#deps;
    const conversation = this.#conversation(conversationId);
    if (conversation.archivedAt !== null) throw new KozmoError('CONVERSATION_ARCHIVED');
    const bot = this.#bot(conversation.botId);
    if (bot.archivedAt !== null) throw new KozmoError('BOT_ARCHIVED');
    if (this.isRunning(conversationId)) throw new KozmoError('TURN_IN_PROGRESS');

    const live = this.#liveFor(conversationId);
    const isFirstMessage = store.nextSeq(conversationId) === 0;
    const now = this.#deps.now();
    const turn: Turn = {
      id: this.#deps.newId(),
      conversationId,
      state: 'queued',
      stopReason: null,
      usage: null,
      error: null,
      startedAt: now,
      endedAt: null,
    };
    const run: TurnRun = {
      turn,
      botId: bot.id,
      approvals: new Map(),
      cancelRequested: false,
      killedBecause: null,
      cancelTimer: null,
      inactivityTimer: null,
      finished: false,
    };
    live.run = run;
    live.transcript.beginTurn(turn.id);
    const item = live.transcript.userMessage(text, author);
    this.#deps.batcher.flush(conversationId);
    store.saveTurn(turn);
    this.#deps.events.emit('turn.changed', { turn });

    const updated: Conversation = {
      ...conversation,
      updatedAt: now,
      ...(conversation.titleIsCustom || !isFirstMessage ? {} : { title: titleFromMessage(text) }),
    };
    store.updateConversation(updated);
    this.#deps.events.emit('conversation.changed', { conversation: updated });
    this.#updateActivity(bot.id);

    // A bot is told who is writing: a message from another bot or from a routine is not the person.
    const prompt =
      author?.kind === 'bot'
        ? `[Message from ${author.name}, another bot of your team. Your reply goes back to ${author.name}, not to the person.]\n\n${text}`
        : author?.kind === 'routine'
          ? `[Routine "${author.name}", run by the clock: nobody is waiting at the screen.]\n\n${text}`
          : text;
    void this.#runTurn(live, run, bot, prompt).catch((error: unknown) => {
      // #runTurn handles its own failures; this is a last resort so a turn never stays open.
      this.#deps.log(`Turn runner failed: ${describeError(error)}`);
      this.#finish(live, run, 'failed', 'error', toUserError(error));
    });
    return { turn, item };
  }

  /** Keeps what the turn spent, with the provider and model, for the usage summary. */
  #recordTokens(
    run: TurnRun,
    bot: Bot,
    tokens: {
      inputTokens?: number | null | undefined;
      outputTokens?: number | null | undefined;
      cachedReadTokens?: number | null | undefined;
      cachedWriteTokens?: number | null | undefined;
    } | null,
  ): void {
    const before = run.turn.usage;
    const manifest = this.#deps.providers.get(bot.providerId);
    run.turn = {
      ...run.turn,
      usage: {
        contextUsed: before?.contextUsed ?? null,
        contextSize: before?.contextSize ?? null,
        costAmount: before?.costAmount ?? null,
        costCurrency: before?.costCurrency ?? null,
        inputTokens: tokens?.inputTokens ?? null,
        outputTokens: tokens?.outputTokens ?? null,
        cacheReadTokens: tokens?.cachedReadTokens ?? null,
        cacheWriteTokens: tokens?.cachedWriteTokens ?? null,
        providerId: bot.providerId,
        // What the agent named, else what the bot is set to use.
        model: before?.model ?? bot.model ?? manifest.defaultModel ?? null,
      },
    };
  }

  async #runTurn(live: LiveConversation, run: TurnRun, bot: Bot, text: string): Promise<void> {
    // `run` changes while this function awaits (cancel, shutdown); read it through a call.
    const over = (): boolean => run.finished;
    const computer = this.#deps.computers.get(bot.computerId);
    let connection: AgentConnection;
    let sessionId: string;
    let prefix: string | null;
    // A turn cancelled while its agent starts is already finished; the agent is kept for later.
    try {
      // The computer is being stopped because the bot was idle: let that finish, then start it
      // again, rather than start an agent the stop would kill.
      const idleStop = this.#idleStops.get(bot.id);
      if (idleStop) {
        this.#deps.log(`Turn ${run.turn.id} waits for the idle stop of bot ${bot.id}`);
        await idleStop;
        if (over()) return;
      }
      await computer.start();
      if (over()) return;
      connection = await this.#ensureConnection(live, bot, computer);
      if (over()) return;
      ({ sessionId, prefix } = await this.#ensureSession(live, connection, bot, computer));
      if (over()) return;
    } catch (error) {
      if (over()) return;
      this.#deps.log(`Could not start the agent: ${describeError(error)}`);
      const manifest = this.#deps.providers.get(bot.providerId);
      this.#finish(
        live,
        run,
        'failed',
        'error',
        explainAgentFailure(error, manifest, 'AGENT_START_FAILED'),
      );
      return;
    }

    this.#setTurnState(live, run, 'running');
    this.#armInactivity(live, run);

    const prompt: acp.ContentBlock[] = [];
    if (prefix) prompt.push({ type: 'text', text: prefix });
    prompt.push({ type: 'text', text });

    type Outcome =
      | { kind: 'response'; response: acp.PromptResponse }
      | { kind: 'error'; error: unknown }
      | { kind: 'ended' };
    const outcome: Outcome = await Promise.race([
      connection.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt }).then(
        (response): Outcome => ({ kind: 'response', response }),
        (error: unknown): Outcome => ({ kind: 'error', error }),
      ),
      connection.ended.then((): Outcome => ({ kind: 'ended' })),
    ]);
    if (over()) return;

    if (outcome.kind === 'response') {
      const result = PromptResultSchema.safeParse(outcome.response);
      if (!result.success) {
        this.#deps.log(`Invalid session/prompt result: ${result.error.message}`);
        this.#finish(live, run, 'failed', 'error', new KozmoError('AGENT_PROTOCOL').toUserError());
        return;
      }
      this.#recordTokens(run, bot, result.data.usage ?? null);
      const reported = result.data.stopReason;
      const stop: StopReason = (knownStopReasons as readonly string[]).includes(reported)
        ? (reported as StopReason)
        : 'end_turn';
      if (stop !== reported) this.#deps.log(`Unknown stop reason ${reported}; treated as end_turn`);
      if (stop === 'cancelled' || run.cancelRequested) {
        this.#finish(live, run, 'cancelled', 'cancelled', null);
        return;
      }
      if (stop === 'refusal') {
        live.transcript.notice('warning', 'The bot declined to continue.', null);
      } else if (stop === 'max_tokens' || stop === 'max_turn_requests') {
        live.transcript.notice(
          'info',
          'The bot stopped because it reached its limit for one reply.',
          null,
        );
      }
      this.#finish(live, run, 'completed', stop, null);
      if (stop === 'end_turn') this.#deps.onTurnSucceeded?.(bot, computer);
      return;
    }

    if (outcome.kind === 'ended' || !connection.alive) {
      const end = await connection.ended;
      if (run.killedBecause === null && !run.cancelRequested) {
        this.#deps.log(
          `Agent exited during a turn (code ${end.exit?.exitCode ?? 'none'}, signal ${end.exit?.signal ?? 'none'}): ${end.stderrTail}`,
        );
      }
      if (run.killedBecause === null && !run.cancelRequested && end.exit?.exitCode === 137) {
        this.#finish(
          live,
          run,
          'failed',
          'error',
          new KozmoError(
            'AGENT_CRASHED',
            'The bot’s agent program was stopped because the computer ran out of memory.',
          ).toUserError(),
        );
        return;
      }
      this.#finishAfterEnd(live, run);
      return;
    }

    // The prompt request failed while the agent is still alive.
    const error = outcome.error;
    if (run.cancelRequested) {
      this.#finish(live, run, 'cancelled', 'cancelled', null);
      return;
    }
    this.#deps.log(`Prompt failed: ${describeError(error)}`);
    const userError = explainAgentFailure(
      error,
      this.#deps.providers.get(bot.providerId),
      'AGENT_ERROR',
    );
    this.#finish(live, run, 'failed', 'error', userError);
    return;
  }

  /** The agent process is gone: decide what that means for the turn. */
  #finishAfterEnd(live: LiveConversation, run: TurnRun): void {
    if (run.killedBecause === 'inactivity') {
      this.#finish(live, run, 'failed', 'error', new KozmoError('AGENT_TIMEOUT').toUserError());
      return;
    }
    if (run.killedBecause === 'cancel-timeout') {
      live.transcript.notice(
        'info',
        'The bot did not stop in time, so Kozmo stopped its program.',
        null,
      );
      this.#finish(live, run, 'cancelled', 'cancelled', null);
      return;
    }
    if (run.killedBecause === 'shutdown') {
      this.#finish(
        live,
        run,
        'cancelled',
        'cancelled',
        new KozmoError('APP_CLOSING').toUserError(),
      );
      return;
    }
    if (run.cancelRequested) {
      this.#finish(live, run, 'cancelled', 'cancelled', null);
      return;
    }
    this.#finish(live, run, 'failed', 'error', new KozmoError('AGENT_CRASHED').toUserError());
    return;
  }

  // --- Agent process and session ---------------------------------------------------------------

  async #ensureConnection(
    live: LiveConversation,
    bot: Bot,
    computer: Computer,
  ): Promise<AgentConnection> {
    if (live.connection?.alive) return live.connection;
    live.connection = null;
    live.sessionId = null;
    const manifest = this.#deps.providers.get(bot.providerId);
    this.#deps.providers.assertSupports(manifest, computer.kind);
    if (computer.kind === 'local') this.#deps.providers.assertInstalledLocally(manifest);
    const preparation = await this.#deps.prepareAgent(bot, computer);
    const launch = resolveAgentLaunch(manifest, bot, computer.kind, {
      ...preparation.variables,
      home: computer.toAgentPath(computer.homePath),
    });
    Object.assign(launch.env, preparation.env);
    live.sessionMode = launch.sessionMode;
    // On a local computer the agent sees this machine's paths; the person sees computer paths.
    live.transcript.setPathRoots(agentRoots(computer));
    const terminals = new ClientTerminals(computer, (terminalId, output) =>
      live.transcript.terminalOutput(terminalId, output),
    );
    const connection = await AgentConnection.start({
      computer,
      launch,
      terminals,
      initializeTimeoutMs: this.#deps.timeouts.initializeMs,
      clientVersion: this.#deps.clientVersion,
      log: this.#deps.log,
      handlers: {
        onActivity: () => {
          if (live.run && !live.run.finished) this.#armInactivity(live, live.run);
        },
        onUpdate: (notification) => this.#onUpdate(live, notification),
        requestPermission: (request, signal) => this.#requestPermission(live, bot, request, signal),
        readTextFile: async (request) => {
          const path = computer.fromAgentPath(request.path);
          const read = await computer.files.read(path, { maxBytes: 50 * 1024 * 1024 });
          let content = Buffer.from(read.data).toString('utf8');
          if (request.line !== undefined && request.line !== null) {
            const lines = content.split('\n');
            const start = Math.max(0, request.line - 1);
            const end =
              request.limit !== undefined && request.limit !== null
                ? start + request.limit
                : undefined;
            content = lines.slice(start, end).join('\n');
          } else if (request.limit !== undefined && request.limit !== null) {
            content = content.split('\n').slice(0, request.limit).join('\n');
          }
          return { content };
        },
        writeTextFile: async (request) => {
          await computer.files.write(computer.fromAgentPath(request.path), request.content);
          return {};
        },
        elicitUrl: (request) => Promise.resolve(this.#elicitUrl(live, request)),
      },
    });
    if (preparation.authenticateWithApiKey && manifest.acpApiKeyAuthentication) {
      try {
        await connection.authenticateWithApiKey(this.#deps.timeouts.sessionMs);
      } catch (error) {
        connection.kill();
        throw error;
      }
    }
    live.connection = connection;
    void connection.ended.then(() => {
      if (live.connection === connection) {
        live.connection = null;
        live.sessionId = null;
      }
    });
    return connection;
  }

  async #ensureSession(
    live: LiveConversation,
    connection: AgentConnection,
    bot: Bot,
    computer: Computer,
  ): Promise<{ sessionId: string; prefix: string | null }> {
    if (live.sessionId !== null) return { sessionId: live.sessionId, prefix: null };
    const { store } = this.#deps;
    const manifest = this.#deps.providers.get(bot.providerId);
    const conversation = this.#conversation(live.conversationId);
    const caps = connection.capabilities;
    const cwd = computer.toAgentPath(computer.homePath);
    const instructions = buildInstructions(bot, computer, this.#deps.teamBrief?.(bot, computer));
    const delivery = instructionsFor(manifest, computer.kind);
    const useSystemPrompt =
      delivery.kind === 'system-prompt' && caps.sessionCapabilities?.systemPrompt != null;
    const systemPrompt: Pick<acp.NewSessionRequest, 'systemPrompt'> = useSystemPrompt
      ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: instructions }] } }
      : {};
    const home = computer.homePath.replace(/\/$/, '');
    let wroteFile = false;
    if (delivery.kind === 'file') {
      wroteFile = await writeBriefFile(computer, `${home}/${delivery.fileName}`, instructions);
    } else if (delivery.kind === 'home-file' && computer.kind === 'container') {
      await computer.files.write(`${home}/${delivery.path.replace(/^\/+/, '')}`, instructions);
    }
    await ensureMemoryFile(computer);
    const prefixParts: string[] = [];
    const delivered =
      useSystemPrompt ||
      wroteFile ||
      (delivery.kind === 'home-file' && computer.kind === 'container');
    if (!delivered) prefixParts.push(instructions);

    let sessionId: string | null = null;
    let configOptions: acp.SessionConfigOption[] | null | undefined;
    if (conversation.agentSessionId !== null && caps.loadSession === true) {
      live.replaying = true;
      try {
        const loaded = await withTimeout(
          connection.agent.request(acp.methods.agent.session.load, {
            sessionId: conversation.agentSessionId,
            cwd,
            mcpServers: [],
            ...systemPrompt,
          } satisfies acp.LoadSessionRequest),
          this.#deps.timeouts.sessionMs,
          () => new KozmoError('AGENT_TIMEOUT'),
        );
        sessionId = conversation.agentSessionId;
        configOptions = loaded.configOptions;
        this.#reportModels(bot.providerId, loaded);
      } catch (error) {
        this.#deps.log(`session/load failed, starting a new session: ${describeError(error)}`);
      } finally {
        live.replaying = false;
      }
    }
    if (sessionId === null) {
      const created = await withTimeout(
        connection.agent.request(acp.methods.agent.session.new, {
          cwd,
          mcpServers: [],
          ...systemPrompt,
        } satisfies acp.NewSessionRequest),
        this.#deps.timeouts.sessionMs,
        () => new KozmoError('AGENT_TIMEOUT'),
      );
      sessionId = checkResult(NewSessionResultSchema, created, 'session/new').sessionId;
      configOptions = created.configOptions;
      this.#reportModels(bot.providerId, created);
      const history = historyContext(store, live.conversationId, live.run?.turn.id ?? null);
      if (history) prefixParts.push(history);
      const updated: Conversation = {
        ...conversation,
        agentSessionId: sessionId,
        updatedAt: this.#deps.now(),
      };
      store.updateConversation(updated);
      this.#deps.events.emit('conversation.changed', { conversation: updated });
    }
    if (live.sessionMode !== null)
      await this.#applyMode(connection, sessionId, live.sessionMode, manifest);
    live.sessionId = sessionId;
    await this.#applyModel(connection, sessionId, bot, configOptions ?? null);
    return { sessionId, prefix: prefixParts.length > 0 ? prefixParts.join('\n\n') : null };
  }

  /** Puts the session in the mode the bot's autonomy needs; a refusal fails the turn. */
  async #applyMode(
    connection: AgentConnection,
    sessionId: string,
    modeId: string,
    manifest: ProviderManifest,
  ): Promise<void> {
    try {
      await withTimeout(
        connection.agent.request(acp.methods.agent.session.setMode, { sessionId, modeId }),
        this.#deps.timeouts.sessionMs,
        () => new KozmoError('AGENT_TIMEOUT'),
      );
    } catch (error) {
      this.#deps.log(`session/set_mode ${modeId} failed: ${describeError(error)}`);
      throw new KozmoError(
        'AGENT_START_FAILED',
        `${manifest.name} refused to work with the autonomy chosen for this bot. Choose another autonomy level in the bot’s settings.`,
        { detail: describeError(error), cause: error },
      );
    }
  }

  /** Models from `configOptions` (category `model`) or the non-standard `models` field. */
  #reportModels(providerId: string, result: unknown): void {
    const models = modelsFromSessionResult(result);
    if (models.length > 0) this.#deps.onModels?.(providerId, models);
  }

  /** The agent asks the person to open a page: shown in the transcript as a link. */
  #elicitUrl(
    live: LiveConversation,
    request: { url: string; message: string },
  ): 'accept' | 'decline' {
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      return 'decline';
    }
    if (parsed.protocol !== 'https:') return 'decline';
    const text = request.message.trim().slice(0, 500);
    live.transcript.notice('info', `${text ? `${text} ` : ''}Open ${parsed.toString()}`, null);
    return 'accept';
  }

  async #applyModel(
    connection: AgentConnection,
    sessionId: string,
    bot: Bot,
    options: acp.SessionConfigOption[] | null,
  ): Promise<void> {
    if (bot.model === null || !Array.isArray(options)) return;
    const manifest = this.#deps.providers.get(bot.providerId);
    if (manifest.modelSelection.kind !== 'session-config') return;
    // Results are not validated by the SDK: a malformed option list only skips model selection.
    try {
      const option = options.find((o) => o.category === 'model' && o.type === 'select');
      if (!option || option.type !== 'select' || option.currentValue === bot.model) return;
      const values = option.options
        .flatMap((o) => ('group' in o ? o.options : [o]))
        .map((o) => o.value);
      if (!values.includes(bot.model)) return;
      await connection.agent.request(acp.methods.agent.session.setConfigOption, {
        sessionId,
        configId: option.id,
        value: bot.model,
      });
    } catch (error) {
      this.#deps.log(`Could not select model ${bot.model}: ${describeError(error)}`);
    }
  }

  #onUpdate(live: LiveConversation, notification: acp.SessionNotification): void {
    if (live.replaying || notification.sessionId !== live.sessionId) return;
    const run = live.run;
    if (!run || run.finished) return; // Updates after the turn ended are not part of any turn.
    const effects = live.transcript.apply(notification.update);
    if (effects.usage) {
      // A later update keeps the model an earlier one named, and tokens already counted.
      const before = run.turn.usage;
      run.turn = {
        ...run.turn,
        usage: {
          ...effects.usage,
          model: effects.usage.model ?? before?.model ?? null,
          providerId: before?.providerId ?? null,
          inputTokens: before?.inputTokens ?? null,
          outputTokens: before?.outputTokens ?? null,
          cacheReadTokens: before?.cacheReadTokens ?? null,
          cacheWriteTokens: before?.cacheWriteTokens ?? null,
        },
      };
    }
    if (effects.title) {
      const conversation = this.#deps.store.getConversation(live.conversationId);
      if (conversation && !conversation.titleIsCustom) {
        const updated = { ...conversation, title: effects.title, titleIsCustom: true };
        this.#deps.store.updateConversation(updated);
        this.#deps.events.emit('conversation.changed', { conversation: updated });
      }
    }
  }

  // --- Approvals -------------------------------------------------------------------------------

  async #requestPermission(
    live: LiveConversation,
    bot: Bot,
    request: acp.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> {
    const run = live.run;
    if (!run || run.finished || run.cancelRequested) return { outcome: { outcome: 'cancelled' } };
    const known = live.transcript.toolCall(request.toolCall.toolCallId);
    const kind = request.toolCall.kind
      ? mapToolKind(request.toolCall.kind)
      : (known?.kind ?? 'other');
    const current = this.#bot(bot.id); // Autonomy may have changed since the turn started.
    if (!needsApproval(current.autonomy, kind)) {
      const option = automaticAllowOption(request.options);
      if (option) return { outcome: { outcome: 'selected', optionId: option.optionId } };
    }

    const approvalId = this.#deps.newId();
    const title = (request.toolCall.title ?? known?.title ?? 'The bot wants to use a tool').slice(
      0,
      MAX_TITLE_CHARS,
    );
    // Approvals are read back through their schema (at the next start too): an option the
    // person could not choose anyway (its id is beyond what `approvals.respond` accepts) is left
    // out, and labels are shortened.
    const options = request.options
      .filter((o) => o.optionId.length > 0 && o.optionId.length <= 200)
      .map((o) => ({
        id: o.optionId,
        label: o.name.slice(0, 200),
        kind: mapPermissionKind(o.kind),
      }));
    const item = live.transcript.approvalRequest({
      approvalId,
      toolCallId: request.toolCall.toolCallId,
      title,
      toolKind: kind,
      options,
    });
    const approval: Approval = {
      id: approvalId,
      conversationId: live.conversationId,
      botId: bot.id,
      turnId: run.turn.id,
      itemId: item.id,
      toolCallId: request.toolCall.toolCallId,
      title,
      toolKind: kind,
      options,
      state: 'pending',
      chosenOptionId: null,
      createdAt: this.#deps.now(),
      decidedAt: null,
    };
    this.#deps.store.saveApproval(approval);
    const response = new Promise<acp.RequestPermissionResponse>((resolve) => {
      run.approvals.set(approvalId, { approval, item, resolve });
    });
    signal.addEventListener(
      'abort',
      () => {
        // The agent withdrew its question (for example after its own cancel).
        if (run.approvals.has(approvalId)) this.#closeApproval(live, run, approvalId, null);
      },
      { once: true },
    );
    this.#disarmInactivity(run);
    this.#setTurnState(live, run, 'waiting-approval');
    this.#updateActivity(bot.id);
    return response;
  }

  /** Answers a pending approval. */
  respond(approvalId: string, optionId: string): Approval {
    for (const live of this.#live.values()) {
      const run = live.run;
      const pending = run?.approvals.get(approvalId);
      if (!run || !pending) continue;
      if (!pending.approval.options.some((o) => o.id === optionId)) {
        throw new KozmoError('VALIDATION', 'That is not one of the choices.');
      }
      return this.#closeApproval(live, run, approvalId, optionId);
    }
    throw new KozmoError('APPROVAL_CLOSED');
  }

  /** Resolves an approval with an option, or withdraws it (`optionId` null). */
  #closeApproval(
    live: LiveConversation,
    run: TurnRun,
    approvalId: string,
    optionId: string | null,
  ): Approval {
    const pending = run.approvals.get(approvalId);
    if (!pending) throw new KozmoError('APPROVAL_CLOSED');
    run.approvals.delete(approvalId);
    const approval: Approval = {
      ...pending.approval,
      state: optionId === null ? 'cancelled' : 'answered',
      chosenOptionId: optionId,
      decidedAt: this.#deps.now(),
    };
    this.#deps.store.saveApproval(approval);
    live.transcript.updateApproval(pending.item, approval.state, optionId);
    pending.resolve(
      optionId === null
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId } },
    );
    if (!run.finished && run.approvals.size === 0) {
      this.#setTurnState(live, run, 'running');
      this.#armInactivity(live, run);
    }
    this.#updateActivity(run.botId);
    return approval;
  }

  // --- Cancel ----------------------------------------------------------------------------------

  /**
   * Cancels the running turn: withdraws approvals, sends `session/cancel`, and kills the agent
   * if the turn has not ended after the grace period.
   */
  async cancel(conversationId: string): Promise<void> {
    const live = this.#live.get(conversationId);
    const run = live?.run;
    if (!live || !run || run.finished) throw new KozmoError('NO_TURN_IN_PROGRESS');
    if (run.cancelRequested) return;
    run.cancelRequested = true;
    for (const approvalId of [...run.approvals.keys()])
      this.#closeApproval(live, run, approvalId, null);

    const connection = live.connection;
    if (run.turn.state === 'queued' || !connection || live.sessionId === null) {
      // Nothing was sent to the agent yet: the turn ends now.
      this.#finish(live, run, 'cancelled', 'cancelled', null);
      return;
    }
    run.cancelTimer = setTimeout(() => {
      if (run.finished) return;
      run.killedBecause = 'cancel-timeout';
      connection.kill();
    }, this.#deps.timeouts.cancelGraceMs);
    try {
      await connection.cancel(live.sessionId);
    } catch (error) {
      this.#deps.log(`session/cancel failed: ${describeError(error)}`);
      run.killedBecause = 'cancel-timeout';
      connection.kill();
    }
  }

  #armInactivity(live: LiveConversation, run: TurnRun): void {
    this.#disarmInactivity(run);
    if (run.finished || run.approvals.size > 0) return;
    run.inactivityTimer = setTimeout(() => {
      if (run.finished || run.approvals.size > 0) return;
      run.killedBecause = 'inactivity';
      if (live.connection) live.connection.kill();
      else this.#finishAfterEnd(live, run);
    }, this.#deps.timeouts.inactivityMs);
  }

  #disarmInactivity(run: TurnRun): void {
    if (run.inactivityTimer) clearTimeout(run.inactivityTimer);
    run.inactivityTimer = null;
  }

  // --- Turn state ------------------------------------------------------------------------------

  #setTurnState(live: LiveConversation, run: TurnRun, state: TurnState): void {
    if (run.finished || run.turn.state === state) return;
    run.turn = { ...run.turn, state };
    this.#deps.batcher.flush(live.conversationId);
    this.#deps.store.saveTurn(run.turn);
    this.#deps.events.emit('turn.changed', { turn: run.turn });
  }

  #finish(
    live: LiveConversation,
    run: TurnRun,
    state: TurnState,
    stopReason: StopReason,
    error: UserError | null,
  ): void {
    if (run.finished) return;
    if (!isTurnFinished(state)) throw new Error(`Not a terminal state: ${state}`);
    run.finished = true;
    if (run.cancelTimer) clearTimeout(run.cancelTimer);
    this.#disarmInactivity(run);
    for (const approvalId of [...run.approvals.keys()])
      this.#closeApproval(live, run, approvalId, null);
    live.transcript.settleOpenToolCalls();
    if (error && state === 'failed') live.transcript.notice('error', error.message, error.code);
    this.#deps.batcher.flush(live.conversationId);
    const bot = this.#deps.store.getBot(run.botId);
    if (bot) {
      try {
        void this.#deps.computers
          .get(bot.computerId)
          .settle()
          .catch((e: unknown) =>
            this.#deps.log(`Settling the computer failed: ${describeError(e)}`),
          );
      } catch (e) {
        this.#deps.log(`Settling the computer failed: ${describeError(e)}`);
      }
    }
    const now = this.#deps.now();
    run.turn = { ...run.turn, state, stopReason, error, endedAt: now };
    this.#deps.store.saveTurn(run.turn);
    this.#deps.events.emit('turn.changed', { turn: run.turn });
    const conversation = this.#deps.store.getConversation(live.conversationId);
    if (conversation) {
      const updated = { ...conversation, updatedAt: now };
      this.#deps.store.updateConversation(updated);
      this.#deps.events.emit('conversation.changed', { conversation: updated });
    }
    this.#updateActivity(run.botId);
    for (const waiter of this.#turnWaiters.get(run.turn.id) ?? []) waiter(run.turn);
    this.#turnWaiters.delete(run.turn.id);
    try {
      this.#deps.onTurnFinished?.(run.turn, run.botId);
    } catch (e) {
      this.#deps.log(`A turn listener failed: ${describeError(e)}`);
    }
  }

  readonly #turnWaiters = new Map<string, ((turn: Turn) => void)[]>();

  /** Resolves with the turn once it has ended (at once when it already has). */
  waitForTurn(turnId: string): Promise<Turn> {
    const stored = this.#deps.store.getTurn(turnId);
    if (stored && isTurnFinished(stored.state)) return Promise.resolve(stored);
    return new Promise((resolve) => {
      const list = this.#turnWaiters.get(turnId) ?? [];
      list.push(resolve);
      this.#turnWaiters.set(turnId, list);
    });
  }

  /** What the bot answered in a turn: the text of its messages, in order. */
  replyOf(turnId: string): string {
    return this.#deps.store
      .listTurnItems(turnId)
      .filter((item): item is Extract<Item, { type: 'bot-message' }> => item.type === 'bot-message')
      .map((item) => item.text.trim())
      .filter(Boolean)
      .join('\n\n');
  }

  // --- Activity --------------------------------------------------------------------------------

  #activityOf(botId: string): BotActivity {
    let state: BotActivityState = 'idle';
    let conversationId: string | null = null;
    for (const live of this.#live.values()) {
      const run = live.run;
      if (!run || run.finished || run.botId !== botId) continue;
      if (run.approvals.size > 0) {
        state = 'waiting';
        conversationId = live.conversationId;
        break;
      }
      state = 'working';
      conversationId = live.conversationId;
    }
    return { botId, state, conversationId };
  }

  #updateActivity(botId: string): void {
    const activity = this.#activityOf(botId);
    if (this.#activity.get(botId) === activity.state) return;
    this.#activity.set(botId, activity.state);
    this.#deps.events.emit('bot.activity', { activity });
  }

  // --- Lifecycle -------------------------------------------------------------------------------

  /** Ends the agents of a conversation (deleted, archived, or its bot changed provider). */
  async closeConversation(conversationId: string): Promise<void> {
    const live = this.#live.get(conversationId);
    if (!live) return;
    if (live.run && !live.run.finished) {
      live.run.killedBecause = 'shutdown';
      live.run.cancelRequested = true;
    }
    const connection = live.connection;
    connection?.kill();
    if (connection) await connection.ended;
    if (live.run && !live.run.finished)
      this.#finish(live, live.run, 'cancelled', 'cancelled', null);
    this.#live.delete(conversationId);
  }

  async closeBot(botId: string): Promise<void> {
    const ids = [...this.#live.values()]
      .filter(
        (live) =>
          this.#deps.store.getConversation(live.conversationId)?.botId === botId ||
          live.run?.botId === botId,
      )
      .map((live) => live.conversationId);
    await Promise.all(ids.map((id) => this.closeConversation(id)));
  }

  /**
   * Stops a bot's agents, then its computer with `stopComputer`, when none of its conversations
   * has a turn; returns false and does nothing otherwise. Deciding and claiming happen at once,
   * so a message sent meanwhile is never lost to the stop: its turn waits until the stop is
   * over and then starts the computer again. Conversations keep their transcript and their
   * agent's session id, so the next turn loads the session.
   */
  async stopIdleBot(botId: string, stopComputer: () => Promise<void>): Promise<boolean> {
    if (
      this.#shuttingDown ||
      this.#idleStops.has(botId) ||
      this.#activityOf(botId).state !== 'idle'
    )
      return false;
    const connections = [...this.#live.values()]
      .filter((live) => this.#botOf(live) === botId)
      .flatMap((live) => {
        const connection = live.connection;
        live.connection = null;
        live.sessionId = null;
        return connection ? [connection] : [];
      });
    const work = (async (): Promise<void> => {
      for (const connection of connections) connection.kill();
      await Promise.all(connections.map((connection) => connection.ended));
      await stopComputer();
    })();
    // Waiting turns only need to know that the stop is over; its failure is the caller's.
    const over = work.then(
      () => undefined,
      () => undefined,
    );
    this.#idleStops.set(botId, over);
    void over.then(() => this.#idleStops.delete(botId));
    await work;
    return true;
  }

  #botOf(live: LiveConversation): string | null {
    return live.run?.botId ?? this.#deps.store.getConversation(live.conversationId)?.botId ?? null;
  }

  /** Stops every agent; open turns end as cancelled. Used when the app quits. */
  async shutdown(): Promise<void> {
    this.#shuttingDown = true;
    const lives = [...this.#live.values()];
    for (const live of lives) {
      if (live.run && !live.run.finished) {
        live.run.killedBecause = 'shutdown';
        live.run.cancelRequested = true;
      }
      live.connection?.kill();
    }
    await Promise.allSettled(
      lives.flatMap((live) => (live.connection ? [live.connection.ended] : [])),
    );
    for (const live of lives) {
      if (live.run && !live.run.finished) {
        this.#finish(
          live,
          live.run,
          'cancelled',
          'cancelled',
          new KozmoError('APP_CLOSING').toUserError(),
        );
      }
    }
    this.#deps.batcher.flushAll();
  }

  // --- Helpers ---------------------------------------------------------------------------------

  #transcriptFor(conversationId: string): Transcript {
    return new Transcript({
      conversationId,
      nextSeq: this.#deps.store.nextSeq(conversationId),
      batcher: this.#deps.batcher,
      newId: this.#deps.newId,
      now: this.#deps.now,
    });
  }

  #liveFor(conversationId: string): LiveConversation {
    let live = this.#live.get(conversationId);
    if (!live) {
      live = {
        conversationId,
        transcript: this.#transcriptFor(conversationId),
        connection: null,
        sessionId: null,
        replaying: false,
        sessionMode: null,
        run: null,
      };
      this.#live.set(conversationId, live);
    }
    return live;
  }

  #conversation(id: string): Conversation {
    const conversation = this.#deps.store.getConversation(id);
    if (!conversation) throw new KozmoError('NOT_FOUND');
    return conversation;
  }

  #bot(id: string): Bot {
    const bot = this.#deps.store.getBot(id);
    if (!bot) throw new KozmoError('NOT_FOUND');
    return bot;
  }
}

/** Host folders an agent's paths start with when they are not computer paths (a local computer). */
export function agentRoots(computer: Pick<Computer, 'toAgentPath'>): string[] {
  const root = computer.toAgentPath('/');
  return root === '/' ? [] : [root];
}

/** A conversation title from the first message: its first line, shortened. */
export function titleFromMessage(text: string): string {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  if (line.length === 0) return 'New conversation';
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}

/** The standing brief given to a bot's agent. */
export function buildInstructions(
  bot: Bot,
  computer: Computer,
  teamBrief: string | null = null,
): string {
  const memory = computer.toAgentPath(`${computer.homePath.replace(/\/$/, '')}/MEMORY.md`);
  const who = bot.role ? `You are ${bot.name}, ${bot.role}.` : `You are ${bot.name}.`;
  const parts = [who];
  if (bot.instructions.trim()) parts.push(bot.instructions.trim());
  parts.push(
    `Your memory is the file ${memory}. Read it at the start of a conversation and keep it up to date with what you learn that will matter later.`,
  );
  if (teamBrief) parts.push(teamBrief);
  return parts.join('\n\n');
}

/** Earlier messages, given as context to a new session when the agent cannot load the old one. */
function historyContext(
  store: Store,
  conversationId: string,
  currentTurnId: string | null,
): string | null {
  const { items } = store.listItems(conversationId, null, 400);
  const messages = items.filter(
    (i): i is Extract<Item, { type: 'user-message' | 'bot-message' }> =>
      (i.type === 'user-message' || i.type === 'bot-message') && i.turnId !== currentTurnId,
  );
  if (messages.length === 0) return null;
  const lines: string[] = [];
  let total = 0;
  for (const message of messages.slice(-LOAD_HISTORY_MESSAGES).reverse()) {
    const text = message.text.length > 2000 ? `${message.text.slice(0, 2000)}…` : message.text;
    const line = `${message.type === 'user-message' ? 'Person' : 'You'}: ${text}`;
    if (total + line.length > LOAD_HISTORY_CHARS) break;
    lines.unshift(line);
    total += line.length;
  }
  return `Earlier in this conversation (for context; do not answer it again):\n\n${lines.join('\n\n')}`;
}

/** The text and code of an ACP error, when it is one. */
function requestErrorParts(error: unknown): { code: number; text: string } | null {
  if (error instanceof acp.RequestError) {
    const data: unknown = error.data;
    const detail = typeof data === 'string' ? data : data === undefined ? '' : JSON.stringify(data);
    return { code: error.code, text: `${error.message} ${detail}` };
  }
  return null;
}

/**
 * Turns what went wrong with an agent into a user-safe error that says what fixes it, including
 * the failures seen in containers (docs/providers.md): not signed in, modes refused as root or
 * in an untrusted folder, the program missing, out of memory.
 */
export function explainAgentFailure(
  error: unknown,
  manifest: Pick<ProviderManifest, 'name' | 'notSignedInHint'>,
  fallback: ErrorCode,
): UserError {
  if (error instanceof KozmoError) {
    if (
      error.code === 'AGENT_START_FAILED' &&
      error.detail &&
      /exited during initialize \(127\)|not found|No such file/i.test(error.detail)
    ) {
      return new KozmoError(
        'AGENT_START_FAILED',
        `${manifest.name} is not installed in this computer. Reset the computer, or on a local computer install it, then try again.`,
      ).toUserError();
    }
    return error.toUserError();
  }
  const parts = requestErrorParts(error);
  if (parts) {
    if (/untrusted folder/i.test(parts.text)) {
      return new KozmoError(
        'AGENT_START_FAILED',
        `${manifest.name} does not trust the bot’s folder, so it refused this autonomy level.`,
      ).toUserError();
    }
    if (/not available in this session|root\/sudo/i.test(parts.text)) {
      return new KozmoError(
        'AGENT_START_FAILED',
        `${manifest.name} refused full autonomy here. Choose another autonomy level in the bot’s settings.`,
      ).toUserError();
    }
    if (
      parts.code === -32000 ||
      /auth(entication)? required|api key (is )?(missing|not valid)|incorrect api key|unauthori[sz]ed|401/i.test(
        parts.text,
      )
    ) {
      return new KozmoError('NOT_SIGNED_IN', manifest.notSignedInHint).toUserError();
    }
    if (parts.code === -32700 || parts.code === -32600)
      return new KozmoError('AGENT_PROTOCOL').toUserError();
    return new KozmoError(
      fallback === 'AGENT_START_FAILED' ? 'AGENT_START_FAILED' : 'AGENT_ERROR',
    ).toUserError();
  }
  return new KozmoError(fallback).toUserError();
}

/** The first line of a brief file Kozmo writes into a bot's folder. */
export const BRIEF_FILE_MARK =
  '<!-- Written by Kozmo: this bot’s brief. Kozmo replaces this file; change the brief in Kozmo. -->';

/**
 * Writes the brief where the agent reads it (`AGENTS.md`, `GEMINI.md` in a local bot's folder),
 * unless a file there is not one Kozmo wrote: a folder the person picked may hold their own,
 * which is never replaced (the brief then goes with the first message). Returns whether the
 * brief was written.
 */
async function writeBriefFile(computer: Computer, file: string, brief: string): Promise<boolean> {
  try {
    const existing = await computer.files.read(file, { maxBytes: BRIEF_FILE_MARK.length * 4 });
    if (!Buffer.from(existing.data).toString('utf8').startsWith(BRIEF_FILE_MARK)) return false;
  } catch (error) {
    if (!(error instanceof KozmoError) || error.code !== 'FILE_NOT_FOUND') throw error;
  }
  await computer.files.write(file, `${BRIEF_FILE_MARK}\n\n${brief}\n`);
  return true;
}

/** Creates `~/MEMORY.md` when it does not exist, so the bot's first read finds it. */
async function ensureMemoryFile(computer: Computer): Promise<void> {
  const file = `${computer.homePath.replace(/\/$/, '')}/MEMORY.md`;
  try {
    await computer.files.stat(file);
  } catch (error) {
    if (!(error instanceof KozmoError) || error.code !== 'FILE_NOT_FOUND') throw error;
    await computer.files.write(file, '# Memory\n\nNotes I keep for myself across conversations.\n');
  }
}

interface ModelValue {
  value: string;
  name?: string | undefined;
}
const ModelValueSchema: z.ZodType<ModelValue> = z.object({
  value: z.string().min(1).max(200),
  name: z.string().max(200).optional(),
});
const SessionModelsSchema = z.object({
  configOptions: z
    .array(
      z.object({
        category: z.string().nullish(),
        type: z.string().optional(),
        options: z
          .array(z.union([ModelValueSchema, z.object({ options: z.array(ModelValueSchema) })]))
          .optional(),
      }),
    )
    .nullish(),
  models: z
    .object({
      availableModels: z
        .array(
          z.object({
            modelId: z.string().min(1).max(200),
            name: z.string().max(200).optional(),
            description: z.string().nullish(),
          }),
        )
        .optional(),
    })
    .nullish(),
});

/** Models a session result offers: `configOptions` first, else the unstable `models` field. */
export function modelsFromSessionResult(result: unknown): ModelInfo[] {
  const parsed = SessionModelsSchema.safeParse(result);
  if (!parsed.success) return [];
  const option = parsed.data.configOptions?.find(
    (o) => o.category === 'model' && o.type === 'select',
  );
  const fromOptions: ModelValue[] = (option?.options ?? []).flatMap((o) =>
    'value' in o ? [o] : o.options,
  );
  if (fromOptions.length > 0) {
    return fromOptions.slice(0, 200).map((o) => ({
      id: o.value,
      label: (o.name ?? o.value).slice(0, 100) || o.value.slice(0, 100),
      description: null,
    }));
  }
  return (parsed.data.models?.availableModels ?? []).slice(0, 200).map((m) => ({
    id: m.modelId,
    label: (m.name ?? m.modelId).slice(0, 100) || m.modelId.slice(0, 100),
    description: m.description ? m.description.slice(0, 300) : null,
  }));
}
