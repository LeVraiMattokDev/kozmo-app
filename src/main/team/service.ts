/**
 * The team: what bots can do with each other and by themselves.
 *
 * - Every bot's computer gets a `kozmo` command. It reaches this service through a small bridge
 *   process Kozmo runs in the computer (`scripts/bridge.mjs`): requests travel over that
 *   process's standard streams, so no network port is opened anywhere.
 * - Any bot can write to another (`kozmo ask`, `kozmo tell`); each pair has one conversation,
 *   which the person can read like any other.
 * - A bot does routines: prompts sent to it on a schedule while Kozmo is open. The person
 *   makes them in the app, or the bot does when asked to do something regularly.
 * - The person may name one bot chief. The chief can also create bots and give routines to
 *   any bot.
 */
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { BotCreateInput } from '../../shared/api';
import { KozmoError, describeError } from '../../shared/errors';
import type { EventSink } from '../../shared/ipc';
import {
  avatarAccessories,
  avatarBodies,
  avatarFaces,
  avatarPalettes,
  isTurnFinished,
  type Bot,
  type Conversation,
  type MessageAuthor,
  type Routine,
  type RoutineSchedule,
  type Turn,
  type UserMessageItem,
} from '../../shared/model';
import type { Computer, ComputerProcess } from '../computers/computer';
import type { Store } from '../storage/store';
import { describeSchedule, nextRun, parseSchedule } from './schedule';
import bridgeSource from './scripts/bridge.mjs?raw';
import commandSource from './scripts/kozmo.mjs?raw';

export interface TeamAgents {
  send(
    conversationId: string,
    text: string,
    author: MessageAuthor | null,
  ): { turn: Turn; item: UserMessageItem };
  isRunning(conversationId: string): boolean;
  waitForTurn(turnId: string): Promise<Turn>;
  replyOf(turnId: string): string;
}

export interface TeamDeps {
  store: Store;
  events: EventSink;
  agents: TeamAgents;
  /** A bot's computer, by its id. */
  computer(computerId: string): Computer;
  /** The kind of a bot's computer, without starting anything. */
  computerKind(computerId: string): 'container' | 'local';
  /** Creates a bot exactly as the interface would. */
  createBot(input: BotCreateInput): Bot;
  /** The provider a name or id designates, or `null`. */
  findProvider(nameOrId: string): { id: string; name: string } | null;
  /** Node inside a container computer, and Electron-as-Node on this machine. */
  containerNode: string;
  hostNode: string;
  newId: () => string;
  now: () => number;
  log: (message: string) => void;
  /** How long `kozmo ask` waits for the other bot (default 20 minutes). */
  askTimeoutMs?: number;
  /** How often due routines are looked for (default 20 seconds). */
  tickMs?: number;
}

export interface CommandResult {
  ok: boolean;
  output: string;
}

const MAX_BOTS = 24;
const MAX_ROUTINES_PER_BOT = 20;
const MAX_ASK_DEPTH = 3;
const BUSY_WAIT_MS = 120_000;

interface Bridge {
  process: ComputerProcess;
  ready: Promise<void>;
}

function fail(message: string): CommandResult {
  return { ok: false, output: message };
}

function pick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)] as T;
}

/** Splits `--flag value` pairs from the words around them; everything after `--` is text. */
export function parseArgs(argv: readonly string[]): {
  words: string[];
  flags: Map<string, string>;
  rest: string | null;
} {
  const words: string[] = [];
  const flags = new Map<string, string>();
  let rest: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--') {
      rest = argv.slice(i + 1).join(' ');
      break;
    }
    if (arg.startsWith('--') && arg.length > 2) {
      const equals = arg.indexOf('=');
      if (equals !== -1) flags.set(arg.slice(2, equals), arg.slice(equals + 1));
      else {
        const next = argv[i + 1];
        if (next !== undefined && !(next.startsWith('--') && next.length > 2)) {
          flags.set(arg.slice(2), next);
          i++;
        } else flags.set(arg.slice(2), '');
      }
    } else words.push(arg);
  }
  return { words, flags, rest };
}

const HELP = `kozmo: talk to your team from your computer.

  kozmo whoami                       who you are in the team
  kozmo bots                         your teammates and what each does
  kozmo ask <bot> <message>          ask a teammate and wait for the answer
  kozmo tell <bot> <message>         write to a teammate without waiting
  kozmo routines                     your routines
  kozmo routine add --name <name> --every <when> [--at HH:MM] [--on mon,thu] -- <what to do>
                                     do something on a schedule. <when> is hourly, daily,
                                     weekdays, weekly, or for example "30 minutes"
  kozmo routine run <id>             run one now
  kozmo routine pause <id>           stop running one for now; "resume" starts it again
  kozmo routine remove <id>          delete one

A message of several lines: put "-" in place of the text and give it on standard input.`;

const CHIEF_HELP = `
As chief of the team you can also:
  kozmo bot create --name <name> [--role <role>] [--agent <agent>] [--model <model>] -- <instructions>
                                     add a bot to the team
  kozmo routines --all               every bot's routines
  kozmo routine add --bot <bot> ...  give a routine to another bot`;

export class TeamService {
  readonly #deps: TeamDeps;
  readonly #bridges = new Map<string, Bridge>();
  /** For a bot being asked: the bots already waiting up the chain, outermost first. */
  readonly #chains = new Map<string, string[]>();
  /** Turns started by a routine, to record how each run ended. */
  readonly #runs = new Map<string, string>();
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;

  constructor(deps: TeamDeps) {
    this.#deps = deps;
  }

  // --- The chief -------------------------------------------------------------------------------

  /** The chief, when the person named one that still exists. */
  chief(): Bot | null {
    const id = this.#deps.store.getSettings().chiefBotId;
    const bot = id ? this.#deps.store.getBot(id) : null;
    return bot && bot.archivedAt === null ? bot : null;
  }

  #isChief(botId: string): boolean {
    return this.chief()?.id === botId;
  }

  // --- The bridge ------------------------------------------------------------------------------

  #paths(computer: Computer): { dir: string; agentDir: string; socket: string } {
    const home = computer.homePath.replace(/\/$/, '');
    const dir = `${home}/.kozmo/bin`;
    const agentDir = computer.toAgentPath(dir);
    const short = computer.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
    const socket =
      computer.kind === 'container'
        ? '/tmp/kozmo.sock'
        : process.platform === 'win32'
          ? `\\\\.\\pipe\\kozmo-${short}`
          : path.join(os.tmpdir(), `kozmo-${short}.sock`);
    return { dir, agentDir, socket };
  }

  /**
   * Puts the `kozmo` command in the bot's computer and starts its bridge. Returns what the
   * bot's agent needs in its environment to find the command. Failing here never stops the
   * bot from working: it only goes without its team.
   */
  async prepare(bot: Bot, computer: Computer): Promise<Record<string, string>> {
    try {
      return await this.#prepare(bot, computer);
    } catch (error) {
      this.#deps.log(`Could not set up the kozmo command for ${bot.name}: ${describeError(error)}`);
      return {};
    }
  }

  async #prepare(bot: Bot, computer: Computer): Promise<Record<string, string>> {
    const { dir, agentDir, socket } = this.#paths(computer);
    const container = computer.kind === 'container';
    const node = container ? this.#deps.containerNode : this.#deps.hostNode;
    const join = (name: string): string =>
      container ? `${agentDir}/${name}` : path.join(agentDir, name);
    await computer.files.write(`${dir}/bridge.mjs`, bridgeSource);
    await computer.files.write(`${dir}/kozmo.mjs`, commandSource);
    await computer.files.write(`${dir}/socket`, `${socket}\n`);
    if (!container && process.platform === 'win32') {
      await computer.files.write(
        `${dir}/kozmo.cmd`,
        `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${node}" "${join('kozmo.mjs')}" %*\r\n`,
      );
    } else {
      const launcher = container
        ? `#!/bin/sh\nexec ${node} ${join('kozmo.mjs')} "$@"\n`
        : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${node}" "${join('kozmo.mjs')}" "$@"\n`;
      await computer.files.write(`${dir}/kozmo`, launcher);
      await computer.exec({
        command: '/bin/sh',
        args: [
          '-c',
          container ? 'chmod 755 "$1" && ln -sf "$1" /usr/local/bin/kozmo' : 'chmod 755 "$1"',
          'kozmo-setup',
          join('kozmo'),
        ],
      });
    }
    await this.#ensureBridge(bot, computer, node, join('bridge.mjs'), socket);
    const env: Record<string, string> = { KOZMO_SOCKET: socket };
    // In a container the command is on the usual path; on this machine its folder is added.
    if (!container) {
      env['PATH'] = `${agentDir}${path.delimiter}${process.env['PATH'] ?? ''}`;
    }
    return env;
  }

  async #ensureBridge(
    bot: Bot,
    computer: Computer,
    node: string,
    script: string,
    socket: string,
  ): Promise<void> {
    const existing = this.#bridges.get(computer.id);
    if (existing?.process.running) {
      await existing.ready;
      return;
    }
    const proc = await computer.spawn({
      command: node,
      args: [script, socket],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
    let markReady: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
      // A bridge that never says it is ready must not hold the bot's agent back.
      setTimeout(resolve, 5000).unref();
    });
    const bridge: Bridge = { process: proc, ready };
    this.#bridges.set(computer.id, bridge);
    const botId = bot.id;
    const lines = readline.createInterface({ input: proc.stdout });
    lines.on('line', (line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof message !== 'object' || message === null) return;
      const m = message as { t?: unknown; id?: unknown; body?: unknown; message?: unknown };
      if (m.t === 'ready') markReady();
      else if (m.t === 'error') this.#deps.log(`kozmo bridge: ${String(m.message)}`);
      else if (m.t === 'req' && typeof m.id === 'number') {
        const id = m.id;
        void this.#answer(botId, m.body).then((body) => {
          if (proc.running) proc.stdin.write(`${JSON.stringify({ t: 'res', id, body })}\n`);
        });
      }
    });
    proc.stderr.resume();
    void proc.exited.then(() => {
      lines.close();
      if (this.#bridges.get(computer.id) === bridge) this.#bridges.delete(computer.id);
    });
    await ready;
  }

  async #answer(botId: string, body: unknown): Promise<CommandResult> {
    const request = body as { argv?: unknown; stdin?: unknown } | null;
    const argv =
      request && Array.isArray(request.argv)
        ? request.argv.filter((a): a is string => typeof a === 'string').slice(0, 200)
        : [];
    const stdin = request && typeof request.stdin === 'string' ? request.stdin : '';
    try {
      return await this.command(botId, argv, stdin);
    } catch (error) {
      if (!(error instanceof KozmoError))
        this.#deps.log(`kozmo ${argv[0] ?? ''} failed: ${describeError(error)}`);
      return fail(error instanceof KozmoError ? error.message : 'Kozmo could not do that.');
    }
  }

  // --- What a bot is told ----------------------------------------------------------------------

  /** Added to a bot's standing brief: its team and the command to reach it. */
  brief(bot: Bot): string {
    const others = this.#deps.store
      .listBots(false)
      .filter((b) => b.id !== bot.id)
      .map((b) => (b.role ? `${b.name} (${b.role})` : b.name));
    const chief = this.chief();
    const lines = [
      others.length > 0
        ? `You work in a team of bots. Your teammates: ${others.join(', ')}.`
        : 'You are, for now, the only bot of your team.',
      'The `kozmo` command in your terminal reaches the team:',
      '- `kozmo bots` lists your teammates and what each does.',
      '- `kozmo ask <name> "<message>"` asks a teammate and waits for the answer; `kozmo tell` does not wait. Ask a teammate when the work is theirs to do, or when they know what you need.',
      '- `kozmo routine add --name "<name>" --every daily --at 09:00 -- <what to do>` makes you do something on a schedule (also `--every hourly`, `--every weekdays`, `--every weekly --on mon`, `--every "30 minutes"`). Make a routine when the person asks you to do something regularly; `kozmo routines` lists yours and `kozmo routine remove <id>` deletes one. Routines run while Kozmo is open.',
      '- `kozmo help` shows everything.',
    ];
    if (chief?.id === bot.id) {
      lines.push(
        'You are the chief of this team. Decide which bot is best suited to each piece of work and hand it over with `kozmo ask`. You can add a bot with `kozmo bot create --name <name> --role <role> -- <its instructions>` and give any bot a routine with `kozmo routine add --bot <name> ...`.',
      );
    } else if (chief) {
      lines.push(`${chief.name} is the chief of the team.`);
    }
    return lines.join('\n');
  }

  // --- The command -----------------------------------------------------------------------------

  /** Runs one `kozmo` command for a bot. */
  async command(botId: string, argv: readonly string[], stdin: string): Promise<CommandResult> {
    const bot = this.#deps.store.getBot(botId);
    if (!bot || bot.archivedAt !== null) return fail('This bot is no longer part of the team.');
    const { words, flags, rest } = parseArgs(argv);
    // "-" stands for the text given on standard input.
    const text = (parts: readonly string[]): string => {
      const joined = (rest ?? parts.filter((p) => p !== '-').join(' ')).trim();
      return joined || stdin.trim();
    };
    const [command, sub, ...more] = words;
    switch (command) {
      case undefined:
      case 'help':
        return { ok: true, output: HELP + (this.#isChief(botId) ? CHIEF_HELP : '') };
      case 'whoami':
        return { ok: true, output: this.#describe(bot, true) };
      case 'bots':
      case 'team':
        return { ok: true, output: this.#listBots(bot) };
      case 'ask':
      case 'tell':
        if (!sub) return fail(`Say who: kozmo ${command} <bot> <message>.`);
        return this.#write(bot, sub, text(more), command === 'ask');
      case 'routines':
        return { ok: true, output: this.#listRoutines(bot, flags) };
      case 'routine':
        return this.#routineCommand(bot, sub, more, flags, text([]));
      case 'bot':
        if (sub !== 'create') return fail('Use: kozmo bot create --name <name> ...');
        return this.#createBot(bot, flags, text(more));
      default:
        return fail(`"${command}" is not a kozmo command. Run kozmo help.`);
    }
  }

  #describe(bot: Bot, self: boolean): string {
    const parts = [bot.name];
    if (bot.role) parts.push(`(${bot.role})`);
    if (this.#isChief(bot.id)) parts.push('· chief of the team');
    if (self) parts.push('· this is you');
    return parts.join(' ');
  }

  #listBots(self: Bot): string {
    const bots = this.#deps.store.listBots(false);
    return bots.map((b) => `- ${this.#describe(b, b.id === self.id)}`).join('\n');
  }

  /** A bot by its name (any case), the start of its name, or its id. */
  #find(name: string): Bot | string {
    const bots = this.#deps.store.listBots(false);
    const wanted = name.trim().toLowerCase();
    const exact = bots.filter((b) => b.name.toLowerCase() === wanted || b.id === name);
    if (exact.length === 1 && exact[0]) return exact[0];
    const starting = bots.filter((b) => b.name.toLowerCase().startsWith(wanted));
    if (exact.length === 0 && starting.length === 1 && starting[0]) return starting[0];
    const names = bots.map((b) => b.name).join(', ');
    return exact.length > 1 || starting.length > 1
      ? `Several bots are called "${name}". The team: ${names}.`
      : `There is no bot called "${name}". The team: ${names}.`;
  }

  // --- Writing to another bot ------------------------------------------------------------------

  async #write(from: Bot, to: string, message: string, wait: boolean): Promise<CommandResult> {
    const { store, agents } = this.#deps;
    const target = this.#find(to);
    if (typeof target === 'string') return fail(target);
    if (target.id === from.id) return fail('That is you. Write to a teammate.');
    if (!message) return fail('Say what to write: the message is empty.');
    if (message.length > 100_000) return fail('That message is too long.');
    // A bot never asks one that is already waiting for it, however long the chain between them.
    const chain = this.#chains.get(from.id) ?? [];
    if (chain.includes(target.id))
      return fail(
        `${target.name} is waiting for your answer. Reply with what you have instead of asking back.`,
      );
    if (chain.length >= MAX_ASK_DEPTH)
      return fail('This request was already passed along several bots. Answer it yourself.');

    let conversation: Conversation | null = store.findPeerConversation(target.id, from.id);
    if (!conversation) {
      const now = this.#deps.now();
      conversation = {
        id: this.#deps.newId(),
        botId: target.id,
        origin: { kind: 'bot', botId: from.id },
        title: `With ${from.name}`,
        titleIsCustom: true,
        agentSessionId: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      store.insertConversation(conversation);
      this.#deps.events.emit('conversation.changed', { conversation });
    }
    // The other bot may still be answering an earlier message of this conversation.
    const deadline = this.#deps.now() + BUSY_WAIT_MS;
    while (agents.isRunning(conversation.id)) {
      if (this.#deps.now() > deadline)
        return fail(`${target.name} is still busy with your previous message. Try again later.`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const { turn } = agents.send(conversation.id, message, {
      kind: 'bot',
      botId: from.id,
      name: from.name,
    });
    if (!wait) return { ok: true, output: `Sent to ${target.name}.` };

    const waiting = [...chain, from.id];
    this.#chains.set(target.id, waiting);
    try {
      const timeoutMs = this.#deps.askTimeoutMs ?? 20 * 60_000;
      const timeout = { timer: null as NodeJS.Timeout | null };
      const finished = await Promise.race([
        agents.waitForTurn(turn.id),
        new Promise<null>((resolve) => {
          timeout.timer = setTimeout(() => resolve(null), timeoutMs);
        }),
      ]);
      if (timeout.timer) clearTimeout(timeout.timer);
      if (finished === null)
        return fail(
          `${target.name} has not answered yet. Its answer will be in its conversation with you; ask again later.`,
        );
      const reply = agents.replyOf(turn.id);
      if (finished.state === 'completed' && reply)
        return { ok: true, output: `${target.name} replied:\n\n${reply}` };
      if (finished.state === 'completed') return fail(`${target.name} finished without a reply.`);
      if (finished.state === 'cancelled')
        return fail(`${target.name} was stopped before answering.`);
      return fail(
        `${target.name} could not answer: ${finished.error?.message ?? 'its turn failed.'}`,
      );
    } finally {
      if (this.#chains.get(target.id) === waiting) this.#chains.delete(target.id);
    }
  }

  // --- Routines --------------------------------------------------------------------------------

  listRoutines(botId: string | null): Routine[] {
    return this.#deps.store.listRoutines(botId);
  }

  #saveRoutine(routine: Routine): Routine {
    this.#deps.store.saveRoutine(routine);
    this.#deps.events.emit('routine.changed', { routine });
    return routine;
  }

  createRoutine(input: {
    botId: string;
    name: string;
    prompt: string;
    schedule: RoutineSchedule;
    enabled: boolean;
    createdByBotId: string | null;
  }): Routine {
    const { store } = this.#deps;
    const bot = store.getBot(input.botId);
    if (!bot) throw new KozmoError('NOT_FOUND', 'This bot no longer exists.');
    if (store.listRoutines(bot.id).length >= MAX_ROUTINES_PER_BOT)
      throw new KozmoError(
        'VALIDATION',
        `${bot.name} already has ${MAX_ROUTINES_PER_BOT} routines. Remove one first.`,
      );
    const now = this.#deps.now();
    return this.#saveRoutine({
      id: this.#deps.newId(),
      botId: bot.id,
      name: input.name,
      prompt: input.prompt,
      schedule: input.schedule,
      enabled: input.enabled,
      conversationId: null,
      createdByBotId: input.createdByBotId,
      createdAt: now,
      lastRunAt: null,
      lastStatus: null,
      nextRunAt: input.enabled ? nextRun(input.schedule, now) : null,
    });
  }

  #routine(routineId: string): Routine {
    const routine = this.#deps.store.getRoutine(routineId);
    if (!routine) throw new KozmoError('NOT_FOUND', 'This routine no longer exists.');
    return routine;
  }

  updateRoutine(
    routineId: string,
    patch: Partial<Pick<Routine, 'name' | 'prompt' | 'schedule' | 'enabled'>>,
  ): Routine {
    const current = this.#routine(routineId);
    const next: Routine = { ...current };
    if (patch.name !== undefined) next.name = patch.name;
    if (patch.prompt !== undefined) next.prompt = patch.prompt;
    if (patch.schedule !== undefined) next.schedule = patch.schedule;
    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    // A new schedule, or switching it back on, counts from now.
    if (!next.enabled) next.nextRunAt = null;
    else if (patch.schedule !== undefined || !current.enabled || current.nextRunAt === null)
      next.nextRunAt = nextRun(next.schedule, this.#deps.now());
    return this.#saveRoutine(next);
  }

  deleteRoutine(routineId: string): void {
    this.#routine(routineId);
    this.#deps.store.deleteRoutine(routineId);
    this.#deps.events.emit('routine.removed', { routineId });
  }

  /** Runs a routine now. A run by the clock that finds the bot busy is put off a minute. */
  runRoutine(routineId: string, by: 'person' | 'clock' = 'person'): Routine {
    const { store, agents } = this.#deps;
    const routine = this.#routine(routineId);
    const now = this.#deps.now();
    const scheduled = routine.enabled ? nextRun(routine.schedule, now) : null;
    const bot = store.getBot(routine.botId);
    if (!bot || bot.archivedAt !== null) {
      if (by === 'person') throw new KozmoError('BOT_ARCHIVED');
      return this.#saveRoutine({ ...routine, lastStatus: 'skipped', nextRunAt: scheduled });
    }
    let conversation = routine.conversationId
      ? store.getConversation(routine.conversationId)
      : null;
    if (!conversation || conversation.archivedAt !== null) {
      conversation = {
        id: this.#deps.newId(),
        botId: bot.id,
        origin: { kind: 'routine', routineId: routine.id },
        title: routine.name,
        titleIsCustom: true,
        agentSessionId: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      store.insertConversation(conversation);
      this.#deps.events.emit('conversation.changed', { conversation });
    }
    if (agents.isRunning(conversation.id)) {
      if (by === 'person')
        throw new KozmoError('TURN_IN_PROGRESS', 'This routine is already running.');
      return this.#saveRoutine({ ...routine, nextRunAt: now + 60_000 });
    }
    try {
      const { turn } = agents.send(conversation.id, routine.prompt, {
        kind: 'routine',
        routineId: routine.id,
        name: routine.name,
      });
      this.#runs.set(turn.id, routine.id);
      return this.#saveRoutine({
        ...routine,
        conversationId: conversation.id,
        lastRunAt: now,
        lastStatus: 'running',
        nextRunAt: scheduled,
      });
    } catch (error) {
      if (by === 'person') throw error;
      this.#deps.log(`Routine ${routine.name} could not start: ${describeError(error)}`);
      return this.#saveRoutine({
        ...routine,
        conversationId: conversation.id,
        lastRunAt: now,
        lastStatus: 'failed',
        nextRunAt: scheduled,
      });
    }
  }

  /** Called when any turn ends: records how a routine's run went. */
  turnFinished(turn: Turn): void {
    const routineId = this.#runs.get(turn.id);
    if (!routineId) return;
    this.#runs.delete(turn.id);
    const routine = this.#deps.store.getRoutine(routineId);
    if (!routine) return;
    this.#saveRoutine({
      ...routine,
      lastStatus:
        turn.state === 'completed'
          ? 'completed'
          : turn.state === 'cancelled'
            ? 'cancelled'
            : 'failed',
    });
  }

  /** Starts looking for due routines. Runs that an earlier session left open are closed. */
  start(): void {
    const { store } = this.#deps;
    for (const routine of store.listRoutines(null)) {
      if (routine.lastStatus !== 'running') continue;
      const conversationId = routine.conversationId;
      const turns = conversationId ? store.listTurns(conversationId) : [];
      const last = turns[turns.length - 1];
      store.saveRoutine({
        ...routine,
        lastStatus:
          last && isTurnFinished(last.state) && last.state === 'completed' ? 'completed' : 'failed',
      });
    }
    const tick = (): void => {
      if (this.#stopped) return;
      const now = this.#deps.now();
      for (const routine of store.listRoutines(null)) {
        if (!routine.enabled || routine.nextRunAt === null || routine.nextRunAt > now) continue;
        try {
          this.runRoutine(routine.id, 'clock');
        } catch (error) {
          this.#deps.log(`Routine ${routine.name} failed to run: ${describeError(error)}`);
        }
      }
    };
    this.#timer = setInterval(tick, this.#deps.tickMs ?? 20_000);
    this.#timer.unref();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    for (const bridge of this.#bridges.values()) bridge.process.kill();
    this.#bridges.clear();
  }

  #routineLine(routine: Routine, withBot: boolean): string {
    const bot = withBot ? this.#deps.store.getBot(routine.botId) : null;
    const state = routine.enabled ? describeSchedule(routine.schedule) : 'paused';
    const last = routine.lastStatus ? `, last run ${routine.lastStatus}` : '';
    return `- ${routine.id.slice(0, 8)}  ${bot ? `${bot.name}: ` : ''}${routine.name} (${state}${last})`;
  }

  #listRoutines(bot: Bot, flags: ReadonlyMap<string, string>): string {
    const all = flags.has('all');
    if ((all || flags.has('bot')) && !this.#isChief(bot.id))
      return (
        'Only the chief of the team sees other bots’ routines. Yours:\n' +
        this.#listRoutines(bot, new Map())
      );
    let botId: string | null = bot.id;
    if (all) botId = null;
    else if (flags.has('bot')) {
      const other = this.#find(flags.get('bot') ?? '');
      if (typeof other === 'string') return other;
      botId = other.id;
    }
    const routines = this.#deps.store.listRoutines(botId);
    if (routines.length === 0) return botId === bot.id ? 'You have no routines.' : 'No routines.';
    return routines.map((r) => this.#routineLine(r, botId !== bot.id)).join('\n');
  }

  /** A routine the bot may touch, from the id (or its beginning) shown by `kozmo routines`. */
  #ownRoutine(bot: Bot, id: string | undefined): Routine | string {
    if (!id) return 'Say which routine: give its id from kozmo routines.';
    const chief = this.#isChief(bot.id);
    const matches = this.#deps.store
      .listRoutines(chief ? null : bot.id)
      .filter((r) => r.id === id || r.id.startsWith(id));
    if (matches.length === 1 && matches[0]) return matches[0];
    return matches.length === 0
      ? `No routine has the id ${id}. Run kozmo routines.`
      : `Several routines start with ${id}. Give more of the id.`;
  }

  #routineCommand(
    bot: Bot,
    sub: string | undefined,
    more: readonly string[],
    flags: ReadonlyMap<string, string>,
    prompt: string,
  ): CommandResult {
    if (sub === 'add') {
      let owner = bot;
      if (flags.has('bot')) {
        const other = this.#find(flags.get('bot') ?? '');
        if (typeof other === 'string') return fail(other);
        if (other.id !== bot.id && !this.#isChief(bot.id))
          return fail('Only the chief of the team gives routines to other bots.');
        owner = other;
      }
      const name = (flags.get('name') ?? '').trim().slice(0, 80);
      if (!name) return fail('Give the routine a name: --name "Morning report".');
      if (!prompt) return fail('Say what to do each time, after "--".');
      if (prompt.length > 20_000) return fail('That is too long for a routine.');
      const schedule = parseSchedule(
        { every: flags.get('every'), at: flags.get('at'), on: flags.get('on') },
        this.#deps.now(),
      );
      if (typeof schedule === 'string') return fail(schedule);
      const routine = this.createRoutine({
        botId: owner.id,
        name,
        prompt,
        schedule,
        enabled: true,
        createdByBotId: bot.id,
      });
      return {
        ok: true,
        output: `Routine "${routine.name}" made${owner.id === bot.id ? '' : ` for ${owner.name}`}: ${describeSchedule(routine.schedule).toLowerCase()}. Its id is ${routine.id.slice(0, 8)}.`,
      };
    }
    if (
      sub === 'remove' ||
      sub === 'delete' ||
      sub === 'pause' ||
      sub === 'resume' ||
      sub === 'run'
    ) {
      const routine = this.#ownRoutine(bot, more[0]);
      if (typeof routine === 'string') return fail(routine);
      if (sub === 'remove' || sub === 'delete') {
        this.deleteRoutine(routine.id);
        return { ok: true, output: `Routine "${routine.name}" removed.` };
      }
      if (sub === 'run') {
        this.runRoutine(routine.id, 'person');
        return { ok: true, output: `Routine "${routine.name}" started.` };
      }
      this.updateRoutine(routine.id, { enabled: sub === 'resume' });
      return {
        ok: true,
        output: `Routine "${routine.name}" ${sub === 'resume' ? 'runs again' : 'is paused'}.`,
      };
    }
    return fail('Use: kozmo routine add | run | pause | resume | remove. Run kozmo help.');
  }

  // --- The chief makes bots --------------------------------------------------------------------

  #createBot(bot: Bot, flags: ReadonlyMap<string, string>, instructions: string): CommandResult {
    if (!this.#isChief(bot.id)) return fail('Only the chief of the team adds bots.');
    const { store } = this.#deps;
    const bots = store.listBots(false);
    if (bots.length >= MAX_BOTS) return fail(`The team already has ${MAX_BOTS} bots.`);
    const name = (flags.get('name') ?? '').trim();
    if (!name) return fail('Give the bot a name: --name "Ada".');
    if (name.length > 40) return fail('That name is too long (40 characters at most).');
    if (bots.some((b) => b.name.toLowerCase() === name.toLowerCase()))
      return fail(`A bot is already called ${name}. Choose another name.`);
    let providerId = bot.providerId;
    const agent = flags.get('agent');
    if (agent) {
      const provider = this.#deps.findProvider(agent);
      if (!provider) return fail(`There is no agent called "${agent}".`);
      providerId = provider.id;
    }
    const kind = this.#deps.computerKind(bot.computerId);
    const created = this.#deps.createBot({
      name,
      avatar: {
        body: pick(avatarBodies),
        face: pick(avatarFaces),
        palette: pick(avatarPalettes),
        accessory: Math.random() < 0.4 ? 'none' : pick(avatarAccessories),
      },
      role: (flags.get('role') ?? '').trim().slice(0, 60),
      instructions: (flags.get('instructions') ?? instructions).slice(0, 20_000),
      providerId,
      model: flags.get('model')?.trim() || (providerId === bot.providerId ? bot.model : null),
      autonomy: null,
      computer:
        kind === 'container'
          ? { kind: 'container', image: null }
          : { kind: 'local', folderToken: null },
      agentCommand: providerId === bot.providerId ? bot.agentCommand : null,
    });
    return {
      ok: true,
      output: `${created.name} joined the team${created.role ? ` as ${created.role}` : ''}. Write to it with: kozmo ask ${created.name} "<message>".`,
    };
  }
}
