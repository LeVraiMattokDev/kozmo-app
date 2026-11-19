import { existsSync, promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { KozmoError, describeError, type UserError } from '../../../shared/errors';
import {
  ComputerPathSchema,
  type ComputerPath,
  type ComputerProgress,
  type ComputerState,
  type ComputerStats,
  type SharedFolder,
} from '../../../shared/model';
import type {
  Computer,
  ComputerProcess,
  ComputerTerminal,
  ExecOptions,
  ExecResult,
  RunSpec,
} from '../computer';
import type { EngineConnection, EngineService } from '../engine/service';
import { isEngineError, toKozmoError } from '../engine/errors';
import {
  ContainerProcess,
  Lifeline,
  execToCompletion,
  openTtyTerminal,
  type ExecTarget,
} from './exec';
import { isInside } from '../paths';
import { ContainerFiles, TOOLS_NODE, normalizeContainerPath } from './files';
import {
  HOME,
  LABEL,
  PATH_ENV,
  containerSpec,
  hostPathForEngine,
  specHash,
  type EngineNames,
  type ResourceLimits,
} from './spec';
import type { ToolsVolume } from './tools';

/** What a container computer is made of; read again every time the container is (re)created. */
export interface ContainerConfig {
  image: string;
  sharedFolders: readonly SharedFolder[];
  /** Auth volumes of the bot's provider (shared credential files). */
  authVolumes: readonly { volume: string; target: string }[];
  limits: ResourceLimits;
}

/** Everything container computers share. */
export interface ContainerContext {
  engine: EngineService;
  tools: ToolsVolume;
  names: EngineNames;
  /** Identifies this Kozmo process (pid files, lifeline). */
  instanceId: string;
  /** The person's user on this machine, for handing back files in shared folders. */
  hostUser: { uid: number; gid: number } | null;
  /**
   * Real paths of this machine that must stay out of every computer even when a shared folder
   * contains them: Kozmo's data and the folders that hold container engine sockets.
   */
  hiddenHostPaths: () => readonly string[];
  log: (message: string) => void;
}

export interface ContainerComputerOptions {
  id: string;
  context: ContainerContext;
  config: () => ContainerConfig;
  onStateChange?: (state: ComputerState, error: UserError | null) => void;
  onProgress?: (progress: ComputerProgress) => void;
}

interface Tracked {
  kill(): void;
  readonly exited: Promise<unknown>;
}

const STOP_GRACE_SECONDS = 5;
const DISK_CACHE_MS = 60_000;

/**
 * A bot's computer: one long-lived, hardened container with a named home volume, the shared
 * tools volume mounted read-only, and the folders the person shared. See docs/ARCHITECTURE.md.
 *
 * It repairs itself: a container stopped, removed or whose main process was killed behind
 * Kozmo's back is started or recreated (keeping the home) by the next operation that needs it.
 */
export class ContainerComputer implements Computer {
  readonly id: string;
  readonly kind = 'container' as const;
  readonly homePath: ComputerPath = HOME;
  readonly files: ContainerFiles;

  readonly #context: ContainerContext;
  readonly #config: () => ContainerConfig;
  readonly #onStateChange: ContainerComputerOptions['onStateChange'];
  readonly #onProgress: ContainerComputerOptions['onProgress'];
  #state: ComputerState = 'missing';
  #containerId: string | null = null;
  #lifeline: Lifeline | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  readonly #tracked = new Set<Tracked>();
  #lastActivity = Date.now();
  #disk: { at: number; bytes: number | null } | null = null;

  constructor(options: ContainerComputerOptions) {
    this.id = options.id;
    this.#context = options.context;
    this.#config = options.config;
    this.#onStateChange = options.onStateChange;
    this.#onProgress = options.onProgress;
    this.files = new ContainerFiles(() => this.#target());
  }

  // --- State -----------------------------------------------------------------------------------

  state(): ComputerState {
    return this.#state;
  }

  lastActivityAt(): number {
    return this.#lastActivity;
  }

  #touch(): void {
    this.#lastActivity = Date.now();
  }

  #setState(state: ComputerState, error: UserError | null = null): void {
    if (state === this.#state && error === null) return;
    this.#state = state;
    this.#onStateChange?.(state, error);
  }

  #progress(progress: Omit<ComputerProgress, 'computerId' | 'done'>, done = false): void {
    this.#onProgress?.({ computerId: this.id, ...progress, done });
  }

  /** Runs lifecycle operations one at a time. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #connect(): Promise<EngineConnection> {
    try {
      return await this.#context.engine.connect();
    } catch (error) {
      const kozmo = toKozmoError(error);
      this.#setState('error', kozmo.toUserError());
      throw kozmo;
    }
  }

  /** Converts a failure, tells the engine service, and records the error state when asked. */
  #fail(error: unknown, recordState: boolean): KozmoError {
    this.#context.engine.noteFailure(error);
    const kozmo = toKozmoError(error);
    this.#context.log(`Computer ${this.id}: ${describeError(error)}`);
    if (recordState) this.#setState('error', kozmo.toUserError());
    return kozmo;
  }

  /** Reads the container's real state from the engine (at start and after the engine returns). */
  refresh(): Promise<ComputerState> {
    return this.#serial(async () => {
      const connection =
        this.#context.engine.current() ?? (await this.#connect().catch(() => null));
      if (!connection) return this.#state;
      try {
        const inspect = await connection.client.inspectContainer(
          this.#context.names.container(this.id),
        );
        if (!inspect) {
          this.#containerId = null;
          this.#setState('missing');
        } else {
          this.#containerId = inspect.Id;
          this.#setState(inspect.State.Running ? 'running' : 'stopped');
        }
      } catch (error) {
        throw this.#fail(error, true);
      }
      return this.#state;
    });
  }

  // --- Lifecycle -------------------------------------------------------------------------------

  ensure(): Promise<void> {
    return this.#serial(() => this.#ensure(false));
  }

  start(): Promise<void> {
    return this.#serial(async () => {
      await this.#ensure(true);
      await this.#startContainer();
    });
  }

  stop(): Promise<void> {
    return this.#serial(() => this.#stop());
  }

  destroy(options: { eraseHome: boolean }): Promise<void> {
    return this.#serial(() => this.#destroy(options.eraseHome));
  }

  #spec(
    connection: EngineConnection,
    config: ContainerConfig,
  ): { spec: Record<string, unknown>; hash: string } {
    const { names } = this.#context;
    const spec = containerSpec({
      image: config.image,
      hostname: 'computer',
      homeVolume: names.home(this.id),
      toolsVolume: names.tools,
      toolsReadOnly: true,
      authVolumes: config.authVolumes,
      sharedFolders: config.sharedFolders,
      hiddenHostPaths: this.#hidden(connection),
      limits: config.limits,
      labels: {},
      engine: connection.engine,
      hostPathForEngine: (p) => hostPathForEngine(p, process.platform, connection.engine),
      useTini: true,
    });
    const hash = specHash(spec);
    spec['Labels'] = names.labels('computer', { [LABEL.computer]: this.id, [LABEL.spec]: hash });
    return { spec, hash };
  }

  /** What to keep out of shared folders: the context's list and the engine in use. */
  #hidden(connection: EngineConnection): string[] {
    const hidden = new Set(this.#context.hiddenHostPaths());
    const endpoint = connection.engine.endpoint;
    if (endpoint.kind === 'unix') {
      for (const dir of socketDirs(endpoint.path)) hidden.add(dir);
    }
    return [...hidden].sort();
  }

  async #ensure(applyChanges: boolean): Promise<void> {
    const connection = await this.#connect();
    const { client } = connection;
    const { names, tools } = this.#context;
    const config = this.#config();
    const name = names.container(this.id);
    try {
      const { spec, hash } = this.#spec(connection, config);
      const inspect = await client.inspectContainer(name);
      if (inspect) {
        this.#containerId = inspect.Id;
        const same = inspect.Config?.Labels?.[LABEL.spec] === hash;
        if (same || inspect.State.Running || !applyChanges) {
          this.#setState(inspect.State.Running ? 'running' : 'stopped');
          return;
        }
        // Shared folders, the provider or the limits changed: recreate the container. Save its
        // filesystem first, so what the bot installed survives (the home is a volume anyway).
        this.#setState('creating');
        this.#progress({
          step: 'container',
          label: 'Applying the computer’s new settings',
          fraction: null,
        });
        try {
          await client.commitContainer(
            inspect.Id,
            names.savedImage(this.id),
            names.labels('computer', { [LABEL.computer]: this.id }),
          );
        } catch (error) {
          this.#context.log(
            `Could not save computer ${this.id} before recreating it: ${describeError(error)}`,
          );
        }
        await client.removeContainer(inspect.Id);
        this.#containerId = null;
      }
      this.#setState('creating');
      const progress = (p: Omit<ComputerProgress, 'computerId' | 'done'>): void =>
        this.#progress(p);
      progress({ step: 'engine', label: `Using ${connection.engine.name}`, fraction: null });
      await tools.ensure(connection, progress);
      if (config.image !== tools.baseImage)
        await tools.ensureImage(connection, config.image, progress);
      progress({ step: 'home', label: 'Preparing the bot’s home', fraction: null });
      await client.createVolume(
        names.home(this.id),
        names.labels('home', { [LABEL.computer]: this.id }),
      );
      for (const auth of config.authVolumes)
        await client.createVolume(auth.volume, names.labels('auth'));
      await checkSharedFolders(config.sharedFolders, this.#hidden(connection));
      progress({ step: 'container', label: 'Creating the computer', fraction: null });
      const saved = names.savedImage(this.id);
      if (await client.imageExists(saved)) spec['Image'] = saved;
      try {
        this.#containerId = await client.createContainer(name, spec);
      } catch (error) {
        // Created at the same moment by another Kozmo operation: use it.
        if (!isEngineError(error, 'conflict')) throw error;
        const again = await client.inspectContainer(name);
        if (!again) throw error;
        this.#containerId = again.Id;
      }
      this.#setState('stopped');
      this.#progress({ step: 'container', label: 'The computer is ready', fraction: 1 }, true);
    } catch (error) {
      if (error instanceof KozmoError && error.code === 'APP_CLOSING') {
        // The app quit during the preparation: nothing is wrong, and nothing was created yet.
        this.#containerId = null;
        this.#setState('missing');
        this.#progress({ step: 'container', label: error.message, fraction: null }, true);
        throw error;
      }
      const kozmo = this.#fail(error, true);
      this.#progress({ step: 'container', label: kozmo.message, fraction: null }, true);
      throw kozmo;
    }
  }

  async #startContainer(): Promise<void> {
    const connection = await this.#connect();
    const id = this.#containerId;
    if (!id)
      throw new KozmoError('COMPUTER_UNAVAILABLE', undefined, {
        detail: 'No container after ensure',
      });
    try {
      const inspect = await connection.client.inspectContainer(id);
      if (!inspect) {
        // Removed between ensure and start: next start recreates it.
        this.#containerId = null;
        this.#setState('missing');
        throw new KozmoError(
          'COMPUTER_UNAVAILABLE',
          'The computer disappeared while starting. Try again.',
        );
      }
      if (!inspect.State.Running) {
        // The engine mounts shared folders again at every start, following links.
        await checkSharedFolders(this.#config().sharedFolders, this.#hidden(connection));
        this.#setState('starting');
        this.#progress({ step: 'starting', label: 'Starting the computer', fraction: null });
        await connection.client.startContainer(id);
      }
      if (!this.#lifeline) {
        const lifeline = await Lifeline.start(this.#execTarget(connection, id));
        this.#lifeline = lifeline;
        void lifeline.ended.then(() => this.#lifelineEnded(lifeline));
      }
      this.#setState('running');
      this.#touch();
      if (!inspect.State.Running)
        this.#progress({ step: 'starting', label: 'The computer is running', fraction: 1 }, true);
    } catch (error) {
      throw this.#fail(error, !(error instanceof KozmoError));
    }
  }

  /** The lifeline ended: the container stopped (or was removed, or the engine went away). */
  #lifelineEnded(lifeline: Lifeline): void {
    if (this.#lifeline !== lifeline) return;
    this.#lifeline = null;
    if (lifeline.closing) return;
    this.#context.log(`Computer ${this.id}: its container stopped unexpectedly`);
    void this.refresh().catch(() => undefined);
  }

  async #stop(): Promise<void> {
    if (this.#state === 'missing' || this.#state === 'error') {
      if (!this.#containerId) return;
    }
    const connection = await this.#connect();
    await this.#killTracked();
    if (this.#lifeline) {
      try {
        await this.#settleWith(connection);
      } catch (error) {
        this.#context.log(`Computer ${this.id}: ownership fix failed: ${describeError(error)}`);
      }
      const lifeline = this.#lifeline;
      this.#lifeline = null;
      await lifeline.close();
    }
    const id = this.#containerId ?? this.#context.names.container(this.id);
    try {
      await connection.client.stopContainer(id, STOP_GRACE_SECONDS);
      const inspect = await connection.client.inspectContainer(id);
      if (!inspect) {
        this.#containerId = null;
        this.#setState('missing');
      } else this.#setState('stopped');
    } catch (error) {
      throw this.#fail(error, true);
    }
  }

  async #destroy(eraseHome: boolean): Promise<void> {
    const connection = await this.#connect();
    const { names } = this.#context;
    for (const t of this.#tracked) t.kill();
    this.#tracked.clear();
    this.#lifeline?.abandon();
    this.#lifeline = null;
    try {
      await connection.client.removeContainer(this.#containerId ?? names.container(this.id));
      this.#containerId = null;
      await connection.client.removeImage(names.savedImage(this.id));
      if (eraseHome) {
        // The engine may still be releasing the container's mounts for a moment.
        for (let attempt = 0; ; attempt++) {
          try {
            await connection.client.removeVolume(names.home(this.id));
            break;
          } catch (error) {
            if (!isEngineError(error, 'conflict') || attempt >= 10) throw error;
            await new Promise((r) => setTimeout(r, 300));
          }
        }
      }
    } catch (error) {
      throw this.#fail(error, true);
    }
    this.#disk = null;
    this.#setState('missing');
  }

  async #killTracked(): Promise<void> {
    const all = [...this.#tracked];
    for (const t of all) t.kill();
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 4000).unref());
    await Promise.race([Promise.allSettled(all.map((t) => t.exited)), timeout]);
  }

  /**
   * Ends every process Kozmo started here and lets go of the computer, leaving it running (the
   * app quits and the settings keep computers running).
   */
  release(): Promise<void> {
    return this.#serial(async () => {
      await this.#killTracked();
      const lifeline = this.#lifeline;
      this.#lifeline = null;
      await lifeline?.close();
    });
  }

  // --- Running things --------------------------------------------------------------------------

  #execTarget(connection: EngineConnection, containerId: string): ExecTarget {
    return {
      client: connection.client,
      containerId,
      instanceId: this.#context.instanceId,
      baseEnv: [PATH_ENV, `HOME=${HOME}`, 'LANG=C.UTF-8'],
      onActivity: () => this.#touch(),
    };
  }

  /** A running container to exec in, starting (or recreating) it when needed. */
  async #target(): Promise<ExecTarget> {
    if (this.#state !== 'running' || !this.#lifeline || !this.#containerId) await this.start();
    const connection = await this.#connect();
    const id = this.#containerId;
    if (!id) throw new KozmoError('COMPUTER_UNAVAILABLE');
    this.#touch();
    return this.#execTarget(connection, id);
  }

  async #withTarget<T>(fn: (target: ExecTarget) => Promise<T>): Promise<T> {
    const target = await this.#target();
    try {
      return await fn(target);
    } catch (error) {
      if (error instanceof KozmoError) throw error;
      // The container stopped before Kozmo noticed (its lifeline has not ended yet): read its
      // real state, start it again and retry once.
      if (isNotRunning(error)) {
        this.#lifeline?.abandon();
        this.#lifeline = null;
        await this.refresh().catch(() => undefined);
        const again = await this.#target();
        try {
          return await fn(again);
        } catch (retryError) {
          if (retryError instanceof KozmoError) throw retryError;
          throw this.#fail(retryError, false);
        }
      }
      throw this.#fail(error, false);
    }
  }

  async exec(spec: RunSpec, options?: ExecOptions): Promise<ExecResult> {
    return this.#withTarget(async (target) => {
      const result = await execToCompletion(
        target,
        { command: spec.command, args: spec.args, env: spec.env ?? {}, cwd: spec.cwd ?? HOME },
        options,
      );
      return {
        exitCode: result.exitCode,
        signal: result.signal,
        stdout: result.stdout,
        stderr: result.stderr,
        truncated: result.truncated,
        timedOut: result.timedOut,
      };
    });
  }

  async spawn(spec: RunSpec): Promise<ComputerProcess> {
    return this.#withTarget(async (target) => {
      const proc = await ContainerProcess.start(target, {
        command: spec.command,
        args: spec.args,
        env: spec.env ?? {},
        cwd: spec.cwd ?? HOME,
      });
      this.#tracked.add(proc);
      void proc.exited.then(() => this.#tracked.delete(proc));
      return proc;
    });
  }

  async openTerminal(size: { cols: number; rows: number }): Promise<ComputerTerminal> {
    return this.#withTarget(async (target) => {
      const terminal = await openTtyTerminal(target, size, HOME);
      const tracked: Tracked = { kill: () => terminal.close(), exited: terminal.exited };
      this.#tracked.add(tracked);
      void terminal.exited.then(() => this.#tracked.delete(tracked));
      return terminal;
    });
  }

  async stats(): Promise<ComputerStats> {
    const empty: ComputerStats = {
      computerId: this.id,
      cpuPercent: null,
      memoryBytes: null,
      memoryLimitBytes: null,
      diskBytes: this.#disk?.bytes ?? null,
      processCount: null,
    };
    if (this.#state !== 'running' || !this.#containerId) return empty;
    const connection = await this.#connect();
    try {
      const stats = await connection.client.stats(this.#containerId);
      const cpu = stats.cpu_stats;
      const pre = stats.precpu_stats;
      let cpuPercent: number | null = null;
      if (
        cpu?.cpu_usage &&
        pre?.cpu_usage &&
        cpu.system_cpu_usage !== undefined &&
        pre.system_cpu_usage !== undefined
      ) {
        const cpuDelta = cpu.cpu_usage.total_usage - pre.cpu_usage.total_usage;
        const systemDelta = cpu.system_cpu_usage - pre.system_cpu_usage;
        if (cpuDelta >= 0 && systemDelta > 0)
          cpuPercent = (cpuDelta / systemDelta) * (cpu.online_cpus ?? 1) * 100;
      }
      return {
        computerId: this.id,
        cpuPercent,
        memoryBytes:
          stats.memory_stats?.usage !== undefined ? Math.round(stats.memory_stats.usage) : null,
        memoryLimitBytes:
          stats.memory_stats?.limit !== undefined ? Math.round(stats.memory_stats.limit) : null,
        diskBytes: await this.#diskUsage(),
        processCount: stats.pids_stats?.current ?? null,
      };
    } catch (error) {
      throw this.#fail(error, false);
    }
  }

  async #diskUsage(): Promise<number | null> {
    if (this.#disk && Date.now() - this.#disk.at < DISK_CACHE_MS) return this.#disk.bytes;
    this.#disk = { at: Date.now(), bytes: this.#disk?.bytes ?? null };
    // Measuring must never start the computer again: it may have been stopped while the stats
    // were read, so this runs in the container as it is, and a stopped one just fails.
    const containerId = this.#containerId;
    if (this.#state !== 'running' || containerId === null) return this.#disk.bytes;
    try {
      const connection = await this.#connect();
      const result = await execToCompletion(
        this.#execTarget(connection, containerId),
        { command: 'du', args: ['-s', '-x', '-B1', HOME], env: {}, cwd: HOME },
        { timeoutMs: 10_000 },
      );
      const bytes = Number(/^(\d+)/.exec(result.stdout)?.[1]);
      this.#disk = { at: Date.now(), bytes: Number.isFinite(bytes) ? bytes : null };
    } catch (error) {
      this.#context.log(`Computer ${this.id}: disk usage failed: ${describeError(error)}`);
    }
    return this.#disk.bytes;
  }

  /** True when files the bot creates in shared folders end up owned by root on this machine. */
  #needsOwnershipFix(connection: EngineConnection): boolean {
    const user = this.#context.hostUser;
    return needsOwnershipFix(process.platform, user, connection.engine);
  }

  async #settleWith(connection: EngineConnection): Promise<void> {
    const user = this.#context.hostUser;
    const folders = this.#config().sharedFolders.filter((f) => !f.readOnly);
    if (!user || folders.length === 0 || !this.#needsOwnershipFix(connection) || !this.#containerId)
      return;
    const target = this.#execTarget(connection, this.#containerId);
    // The tools volume's Node.js, which the bot cannot replace (a `find` on the bot's PATH could
    // be one that does nothing).
    await execToCompletion(
      target,
      {
        command: TOOLS_NODE,
        args: [
          '-e',
          SETTLE_HELPER,
          String(user.uid),
          String(user.gid),
          ...folders.map((f) => `/shared/${f.name}`),
        ],
        env: {},
        cwd: '/',
      },
      { timeoutMs: 120_000 },
    );
  }

  /**
   * Hands files the bot created in read-write shared folders back to the person, on engines
   * where they would otherwise belong to root (a rootful engine on Linux), and clears set-user and
   * set-group bits there.
   */
  async settle(): Promise<void> {
    if (this.#state !== 'running' || !this.#lifeline) return;
    const connection = this.#context.engine.current();
    if (!connection) return;
    await this.#settleWith(connection);
  }

  // --- Paths -----------------------------------------------------------------------------------

  toAgentPath(p: ComputerPath): string {
    return normalizeContainerPath(p);
  }

  fromAgentPath(agentPath: string): ComputerPath {
    if (!agentPath.startsWith('/') || agentPath.includes('\0')) {
      throw new KozmoError('PATH_OUTSIDE_COMPUTER', undefined, {
        detail: `Agent path ${agentPath}`,
      });
    }
    const normalized = path.posix.normalize(agentPath);
    if (!ComputerPathSchema.safeParse(normalized).success) {
      throw new KozmoError('PATH_OUTSIDE_COMPUTER', undefined, {
        detail: `Agent path ${agentPath}`,
      });
    }
    return normalizeContainerPath(normalized);
  }
}

/**
 * Proves each shared folder is still the folder the person picked. The engine follows links when
 * it mounts a folder, so a bot that can write next to a shared folder (through another share, or
 * another bot's) could otherwise replace it with a link to any folder of this machine.
 */
export async function checkSharedFolders(
  folders: readonly SharedFolder[],
  hidden: readonly string[],
): Promise<void> {
  for (const folder of folders) {
    if (hidden.some((h) => isInside(h, folder.hostPath))) {
      throw new KozmoError(
        'COMPUTER_UNAVAILABLE',
        `The shared folder “${folder.name}” holds Kozmo’s own data or the container engine, so no bot may have it. Stop sharing it.`,
      );
    }
    const real = await fs.realpath(folder.hostPath).catch(() => null);
    const stat = real === null ? null : await fs.stat(real).catch(() => null);
    if (!stat?.isDirectory()) {
      throw new KozmoError(
        'COMPUTER_UNAVAILABLE',
        `The shared folder “${folder.name}” no longer exists on this machine. Stop sharing it or put it back.`,
      );
    }
    if (real !== folder.hostPath) {
      throw new KozmoError(
        'COMPUTER_UNAVAILABLE',
        `The shared folder “${folder.name}” was replaced by a link on this machine. Stop sharing it, then share the folder again.`,
        { detail: `${folder.hostPath} now resolves to ${real}` },
      );
    }
  }
}

/**
 * True when what a bot writes in a shared folder belongs to root on this machine: a rootful
 * engine (Docker, or Podman run as root) on Linux, used by someone other than root.
 */
export function needsOwnershipFix(
  platform: NodeJS.Platform,
  user: { uid: number } | null,
  engine: { rootless: boolean; virtualized: boolean },
): boolean {
  return (
    platform === 'linux' &&
    user !== null &&
    user.uid !== 0 &&
    !engine.rootless &&
    !engine.virtualized
  );
}

/**
 * Walks read-write shared folders without following links or leaving their file system: hands
 * what belongs to root back to the person (`argv`: uid, gid, folders), and clears set-user and
 * set-group bits of files, so nothing the bot left there runs with someone else's rights on this
 * machine.
 */
export const SETTLE_HELPER = String.raw`
const fs = require('fs'), path = require('path');
const [uid, gid, ...roots] = process.argv.slice(1);
for (const root of roots) {
  let top; try { top = fs.lstatSync(root); } catch { continue; }
  const stack = [root];
  while (stack.length > 0) {
    const p = stack.pop();
    let st; try { st = fs.lstatSync(p); } catch { continue; }
    if (st.dev !== top.dev) continue;
    if (st.uid === 0) { try { fs.lchownSync(p, Number(uid), Number(gid)); } catch {} }
    if (st.isFile() && (st.mode & 0o6000)) { try { fs.chmodSync(p, st.mode & 0o1777); } catch {} }
    if (st.isDirectory()) { try { for (const n of fs.readdirSync(p)) stack.push(path.join(p, n)); } catch {} }
  }
}
`;

/**
 * The real folders that hold an engine socket: the one it is reached through and, when that is
 * a link, the one it points to.
 */
export function socketDirs(socketPath: string): string[] {
  const dirs = new Set<string>();
  for (const candidate of [socketPath, realpathOrSelf(socketPath)]) {
    if (existsSync(candidate)) dirs.add(realpathOrSelf(path.dirname(candidate)));
  }
  return [...dirs];
}

function realpathOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** The engine refused because the container is not running (Docker: 409; Podman: 500). */
function isNotRunning(error: unknown): boolean {
  return (
    isEngineError(error) &&
    (error.kind === 'conflict' || error.kind === 'server' || error.kind === 'not-found') &&
    /not running|state improper|is paused|no such container/i.test(error.message)
  );
}
