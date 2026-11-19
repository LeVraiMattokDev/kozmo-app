import { randomUUID } from 'node:crypto';
import type { Duplex, Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type {
  ComputerProcess,
  ComputerTerminal,
  ExecOptions,
  ExecResult,
  ProcessExit,
} from '../computer';
import type { EngineClient } from '../engine/client';
import { isEngineError } from '../engine/errors';
import { demultiplex } from '../engine/mux';

/** Where Kozmo keeps the pid files of what it started (a tmpfs, emptied when the computer stops). */
export const PID_DIR = '/run/kozmo';
/** How long a process gets after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 1500;

/**
 * Starts the command after writing its pid (which is also its process group: an exec'd process
 * is a session leader on both Docker and Podman) to a file, so Kozmo can signal it from inside
 * the container. `ExecInspect.Pid` is a host pid and cannot be used there.
 */
const RUN_WRAPPER = 'p=$1; shift; echo $$ > "$p"; exec "$@"';

/** Signals a process group by pid file; silent when it is already gone. */
const KILL_SCRIPT =
  'p=$(cat "$1" 2>/dev/null) || exit 0; [ -n "$p" ] || exit 0; kill -s "$2" -- "-$p" 2>/dev/null || kill -s "$2" "$p" 2>/dev/null; exit 0';

/**
 * Runs for as long as Kozmo keeps its stdin open. When Kozmo exits or crashes, the engine closes
 * that stdin and the script ends every process this Kozmo instance started in the computer.
 */
const LIFELINE_SCRIPT = [
  'inst=$1; d=' + PID_DIR,
  'cat >/dev/null',
  'for sig in TERM KILL; do',
  '  for f in "$d/$inst".*.pid; do [ -f "$f" ] || continue; p=$(cat "$f"); [ -n "$p" ] || continue; kill -s $sig -- "-$p" 2>/dev/null || kill -s $sig "$p" 2>/dev/null; done',
  '  [ $sig = KILL ] || sleep 1',
  'done',
  'rm -f "$d/$inst".*.pid',
].join('\n');

/** Kills what other (earlier) Kozmo instances left in the computer. */
const STALE_SCRIPT = [
  'inst=$1; d=' + PID_DIR,
  'for f in "$d"/*.pid; do [ -f "$f" ] || continue; case "$f" in "$d/$inst".*) continue ;; esac',
  '  p=$(cat "$f"); [ -n "$p" ] && { kill -s KILL -- "-$p" 2>/dev/null || kill -s KILL "$p" 2>/dev/null; }; rm -f "$f"',
  'done',
].join('\n');

export interface ExecTarget {
  client: EngineClient;
  containerId: string;
  /** Identifies this Kozmo process; pid files are named after it. */
  instanceId: string;
  /** Environment added to every exec (never secrets). */
  baseEnv: readonly string[];
  /** Called on every sign of activity (output, input), for idle tracking. */
  onActivity: () => void;
}

export interface StartSpec {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  cwd: string;
}

function envList(base: readonly string[], env: Readonly<Record<string, string>>): string[] {
  return [...base, ...Object.entries(env).map(([k, v]) => `${k}=${v}`)];
}

/** Runs a short helper command to completion, ignoring its output. */
async function runQuiet(target: ExecTarget, cmd: readonly string[]): Promise<number | null> {
  const execId = await target.client.createExec(target.containerId, {
    cmd,
    env: [...target.baseEnv],
    workingDir: '/',
    tty: false,
    stdin: false,
  });
  const socket = await target.client.startExec(execId, false);
  socket.resume();
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve());
    socket.once('end', () => resolve());
    socket.once('error', () => resolve());
  });
  return exitCodeOf(target.client, execId);
}

/** Waits for the engine to report the exec finished; `null` when it cannot tell. */
async function exitCodeOf(client: EngineClient, execId: string): Promise<number | null> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const info = await client.inspectExec(execId);
      if (!info.Running) return info.ExitCode ?? null;
    } catch (error) {
      if (isEngineError(error)) return null;
      throw error;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

/** A process started in a container with piped stdio. */
export class ContainerProcess implements ComputerProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly exited: Promise<ProcessExit>;
  readonly pidFile: string;
  #running = true;
  #killTimer: NodeJS.Timeout | null = null;
  readonly #target: ExecTarget;
  readonly #socket: Duplex;

  private constructor(target: ExecTarget, socket: Duplex, execId: string, pidFile: string) {
    this.#target = target;
    this.#socket = socket;
    this.pidFile = pidFile;
    const { stdout, stderr } = demultiplex(socket);
    stdout.on('data', () => target.onActivity());
    stderr.on('data', () => target.onActivity());
    this.stdout = stdout;
    this.stderr = stderr;
    this.stdin = socket;
    // Writes after the process ended fail with EPIPE; that is reported through `exited`.
    socket.on('error', () => undefined);
    this.exited = new Promise<ProcessExit>((resolve) => {
      socket.once('close', () => {
        void exitCodeOf(target.client, execId).then(
          (code) => this.#finish(resolve, code),
          () => this.#finish(resolve, null),
        );
      });
    });
    socket.resume();
  }

  #finish(resolve: (exit: ProcessExit) => void, code: number | null): void {
    this.#running = false;
    if (this.#killTimer) clearTimeout(this.#killTimer);
    // Forget the pid file so a reused pid is never signalled.
    void runQuiet(this.#target, ['rm', '-f', this.pidFile]).catch(() => undefined);
    // 128 + n is how a shell reports death by signal n.
    const signal = code !== null && code > 128 && code < 160 ? signalName(code - 128) : null;
    resolve({ exitCode: signal ? null : code, signal });
  }

  static async start(target: ExecTarget, spec: StartSpec): Promise<ContainerProcess> {
    const pidFile = `${PID_DIR}/${target.instanceId}.${randomUUID()}.pid`;
    const execId = await target.client.createExec(target.containerId, {
      cmd: ['/bin/sh', '-c', RUN_WRAPPER, 'kozmo-run', pidFile, spec.command, ...spec.args],
      env: envList(target.baseEnv, spec.env),
      workingDir: spec.cwd,
      tty: false,
      stdin: true,
    });
    const socket = await target.client.startExec(execId, false);
    target.onActivity();
    return new ContainerProcess(target, socket, execId, pidFile);
  }

  get running(): boolean {
    return this.#running;
  }

  kill(): void {
    if (!this.#running || this.#killTimer) return;
    if (!this.#socket.writableEnded) this.#socket.end();
    const signal = (name: 'TERM' | 'KILL'): void => {
      void runQuiet(this.#target, [
        '/bin/sh',
        '-c',
        KILL_SCRIPT,
        'kozmo-kill',
        this.pidFile,
        name,
      ]).catch(() => undefined);
    };
    signal('TERM');
    this.#killTimer = setTimeout(() => {
      if (!this.#running) return;
      signal('KILL');
      // If even that does not end the stream (engine gone), stop waiting for it.
      setTimeout(() => {
        if (this.#running) this.#socket.destroy();
      }, KILL_GRACE_MS);
    }, KILL_GRACE_MS);
  }
}

function signalName(n: number): string {
  const names: Record<number, string> = {
    1: 'SIGHUP',
    2: 'SIGINT',
    9: 'SIGKILL',
    15: 'SIGTERM',
    6: 'SIGABRT',
    11: 'SIGSEGV',
  };
  return names[n] ?? `SIG${n}`;
}

/** Runs a command to completion with output limits and a timeout. */
export async function execToCompletion(
  target: ExecTarget,
  spec: StartSpec,
  options: ExecOptions & { stdinData?: Buffer | Readable } = {},
): Promise<ExecResult & { stdoutBytes: Buffer }> {
  const maxBytes = options.maxOutputBytes ?? 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const proc = await ContainerProcess.start(target, spec);
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let outBytes = 0;
  let errBytes = 0;
  let truncated = false;
  let timedOut = false;
  proc.stdout.on('data', (chunk: Buffer) => {
    if (outBytes >= maxBytes) {
      truncated = true;
      return;
    }
    out.push(chunk);
    outBytes += chunk.length;
  });
  proc.stderr.on('data', (chunk: Buffer) => {
    if (errBytes >= maxBytes) {
      truncated = true;
      return;
    }
    err.push(chunk);
    errBytes += chunk.length;
  });
  const stdinData =
    options.stdinData ?? (options.stdin !== undefined ? Buffer.from(options.stdin) : undefined);
  if (stdinData === undefined) proc.stdin.end();
  else if (Buffer.isBuffer(stdinData)) proc.stdin.end(stdinData);
  else stdinData.pipe(proc.stdin);
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  const exit = await proc.exited;
  clearTimeout(timer);
  const stdoutBytes = Buffer.concat(out).subarray(0, maxBytes);
  return {
    exitCode: exit.exitCode,
    signal: exit.signal,
    stdout: stdoutBytes.toString('utf8'),
    stderr: Buffer.concat(err).subarray(0, maxBytes).toString('utf8'),
    stdoutBytes,
    truncated,
    timedOut,
  };
}

/** An interactive shell with a real TTY. */
export async function openTtyTerminal(
  target: ExecTarget,
  size: { cols: number; rows: number },
  cwd: string,
  command: readonly string[] = [
    '/bin/sh',
    '-c',
    'if command -v bash >/dev/null 2>&1; then exec bash -l; else exec sh -l; fi',
  ],
  env: Readonly<Record<string, string>> = {},
): Promise<
  ComputerTerminal & { readonly execId: string; readonly exited: Promise<number | null> }
> {
  const pidFile = `${PID_DIR}/${target.instanceId}.${randomUUID()}.pid`;
  const execId = await target.client.createExec(target.containerId, {
    cmd: ['/bin/sh', '-c', RUN_WRAPPER, 'kozmo-run', pidFile, ...command],
    env: envList(target.baseEnv, { TERM: 'xterm-256color', COLORTERM: 'truecolor', ...env }),
    workingDir: cwd,
    tty: true,
    stdin: true,
  });
  const socket = await target.client.startExec(execId, true);
  const decoder = new StringDecoder('utf8');
  const dataListeners: ((data: string) => void)[] = [];
  const exitListeners: ((code: number | null) => void)[] = [];
  const early: string[] = [];
  socket.on('error', () => undefined);
  socket.on('data', (chunk: Buffer) => {
    target.onActivity();
    const text = decoder.write(chunk);
    if (!text) return;
    if (dataListeners.length === 0) early.push(text);
    for (const listener of dataListeners) listener(text);
  });
  let closed = false;
  const exited = new Promise<number | null>((resolve) => {
    socket.once('close', () => {
      closed = true;
      void exitCodeOf(target.client, execId).then(resolve, () => resolve(null));
    });
  });
  void exited.then((code) => {
    void runQuiet(target, ['rm', '-f', pidFile]).catch(() => undefined);
    for (const listener of exitListeners) listener(code);
  });
  const resize = (cols: number, rows: number): void => {
    if (closed) return;
    void target.client.resizeExec(execId, cols, rows).catch(() => undefined);
  };
  socket.resume();
  // The first size must be in place before the person types (Podman applies it late otherwise).
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await target.client.resizeExec(execId, size.cols, size.rows);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  return {
    tty: true,
    execId,
    exited,
    write(data) {
      if (closed) return;
      target.onActivity();
      socket.write(data);
    },
    resize,
    onData(listener) {
      dataListeners.push(listener);
      for (const text of early.splice(0)) listener(text);
    },
    onExit(listener) {
      exitListeners.push(listener);
    },
    close() {
      if (closed) return;
      void runQuiet(target, ['/bin/sh', '-c', KILL_SCRIPT, 'kozmo-kill', pidFile, 'HUP']).catch(
        () => undefined,
      );
      setTimeout(() => {
        if (!closed) socket.destroy();
      }, KILL_GRACE_MS);
    },
  };
}

/** The lifeline exec of one Kozmo instance in one computer. */
export class Lifeline {
  readonly ended: Promise<void>;
  readonly #socket: Duplex;
  #closing = false;

  private constructor(socket: Duplex) {
    this.#socket = socket;
    socket.on('error', () => undefined);
    socket.resume();
    this.ended = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  }

  static async start(target: ExecTarget): Promise<Lifeline> {
    // First end what an earlier Kozmo left behind (its own lifeline should have, unless the
    // engine never noticed that it went away).
    await runQuiet(target, ['/bin/sh', '-c', STALE_SCRIPT, 'kozmo-stale', target.instanceId]);
    const execId = await target.client.createExec(target.containerId, {
      cmd: ['/bin/sh', '-c', LIFELINE_SCRIPT, 'kozmo-lifeline', target.instanceId],
      env: [...target.baseEnv],
      workingDir: '/',
      tty: false,
      stdin: true,
    });
    return new Lifeline(await target.client.startExec(execId, false));
  }

  /** True while Kozmo did not ask it to end. */
  get closing(): boolean {
    return this.#closing;
  }

  /** Ends it on purpose: the script then ends every process of this instance. */
  async close(timeoutMs = 5000): Promise<void> {
    this.#closing = true;
    if (!this.#socket.writableEnded) this.#socket.end();
    const timer = new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref());
    await Promise.race([this.ended, timer]);
    this.#socket.destroy();
  }

  /** Drops the connection without the clean-up (used when the container is going away anyway). */
  abandon(): void {
    this.#closing = true;
    this.#socket.destroy();
  }
}
