import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { KozmoError, describeError } from '../../shared/errors';
import type { ComputerProcess, ExecOptions, ExecResult, ProcessExit } from './computer';

export interface HostSpawnSpec {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/** How long a process gets to exit after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 1500;
/** How long to wait for stdio to close after the process itself exited. */
const CLOSE_GRACE_MS = 500;

const isWindows = process.platform === 'win32';

/**
 * Quotes one argument for `cmd.exe`, escaping its metacharacters. Needed on Windows to run
 * `.cmd` and `.bat` shims (for example `npx.cmd`), which Node refuses to start without a shell.
 */
export function quoteForCmd(value: string): string {
  let arg = value.replace(/(\\*)"/g, '$1$1\\"');
  arg = arg.replace(/(\\*)$/, '$1$1');
  arg = `"${arg}"`;
  return arg.replace(/[()%!^"<>&|;, ]/g, '^$&');
}

/**
 * Windows only: finds the file a command name refers to, the way `cmd.exe` would (the current
 * folder is not searched). Returns `null` when nothing matches.
 */
export function resolveWindowsCommand(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
): string | null {
  const extensions = (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const candidates = (base: string): string[] =>
    path.extname(base) ? [base] : extensions.map((ext) => base + ext.toLowerCase());
  const hasSeparator = /[\\/]/.test(command);
  const folders = hasSeparator
    ? ['']
    : (env['PATH'] ?? env['Path'] ?? '').split(path.delimiter).filter(Boolean);
  for (const folder of folders) {
    const base = folder === '' ? path.resolve(cwd, command) : path.join(folder, command);
    for (const candidate of candidates(base)) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Starts a process on this machine with piped stdio, in its own process group on POSIX so the
 * whole tree can be killed. Resolves once the process has started; rejects with
 * `AGENT_START_FAILED`-style errors left to the caller by passing `startErrorCode`.
 */
export function spawnHostProcess(
  spec: HostSpawnSpec,
  startErrorCode: 'AGENT_START_FAILED' | 'COMPUTER_UNAVAILABLE' = 'COMPUTER_UNAVAILABLE',
): Promise<ComputerProcess> {
  let child: ChildProcess;
  let command = spec.command;
  if (isWindows) {
    const resolved = resolveWindowsCommand(spec.command, spec.env, spec.cwd);
    if (resolved === null) {
      return Promise.reject(
        new KozmoError(startErrorCode, undefined, { detail: `Command not found: ${spec.command}` }),
      );
    }
    command = resolved;
  }
  try {
    if (isWindows && /\.(cmd|bat)$/i.test(command)) {
      const line = [command, ...spec.args].map(quoteForCmd).join(' ');
      child = spawn(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
        cwd: spec.cwd,
        env: spec.env,
        stdio: 'pipe',
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
    } else {
      child = spawn(command, [...spec.args], {
        cwd: spec.cwd,
        env: spec.env,
        stdio: 'pipe',
        windowsHide: true,
        detached: !isWindows,
      });
    }
  } catch (error) {
    return Promise.reject(
      new KozmoError(startErrorCode, undefined, { detail: describeError(error), cause: error }),
    );
  }

  return new Promise<ComputerProcess>((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(
        new KozmoError(startErrorCode, undefined, { detail: describeError(error), cause: error }),
      );
    };
    child.once('error', onError);
    child.once('spawn', () => {
      child.off('error', onError);
      resolve(wrapChild(child));
    });
  });
}

function wrapChild(child: ChildProcess): ComputerProcess {
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) throw new KozmoError('INTERNAL');
  let running = true;
  let killTimer: NodeJS.Timeout | undefined;

  const exited = new Promise<ProcessExit>((resolve) => {
    let exit: ProcessExit | null = null;
    let closeTimer: NodeJS.Timeout | undefined;
    const finish = (): void => {
      if (!running) return;
      running = false;
      if (closeTimer) clearTimeout(closeTimer);
      if (killTimer) clearTimeout(killTimer);
      resolve(exit ?? { exitCode: null, signal: null });
    };
    child.on('exit', (code, signal) => {
      exit = { exitCode: code, signal };
      // Grandchildren can hold stdio open; do not wait for them forever.
      closeTimer = setTimeout(finish, CLOSE_GRACE_MS);
    });
    child.on('close', (code, signal) => {
      exit ??= { exitCode: code, signal };
      finish();
    });
    child.on('error', () => {
      // Errors after start (for example a failed kill) end in 'exit'/'close' as well.
    });
  });

  // Writes to a process that has exited fail with EPIPE; that is reported through `exited`.
  stdin.on('error', () => undefined);

  const kill = (): void => {
    if (!running) return;
    signalTree(child, 'SIGTERM');
    killTimer ??= setTimeout(() => {
      if (running) signalTree(child, 'SIGKILL');
    }, KILL_GRACE_MS);
  };

  return {
    stdin,
    stdout,
    stderr,
    exited,
    get running() {
      return running;
    },
    kill,
  };
}

function signalTree(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (isWindows) {
    // taskkill /T ends the whole tree; /F because console programs ignore polite requests.
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', () => child.kill());
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is gone already, or the child was not a group leader: signal it directly.
    child.kill(signal);
  }
}

/** Runs a process to completion with output limits and a timeout. */
export async function execHost(
  spec: HostSpawnSpec,
  options: ExecOptions = {},
): Promise<ExecResult> {
  const maxBytes = options.maxOutputBytes ?? 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const proc = await spawnHostProcess(spec);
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
  if (options.stdin !== undefined) proc.stdin.end(options.stdin);
  else proc.stdin.end();
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  const exit = await proc.exited;
  clearTimeout(timer);
  const clip = (chunks: Buffer[]): string =>
    Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
  return {
    exitCode: exit.exitCode,
    signal: exit.signal,
    stdout: clip(out),
    stderr: clip(err),
    truncated,
    timedOut,
  };
}
