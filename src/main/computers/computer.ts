import type { Readable, Writable } from 'node:stream';
import type {
  ComputerKind,
  ComputerPath,
  ComputerState,
  ComputerStats,
  FileEntry,
} from '../../shared/model';

/** A program to run inside a computer. `cwd` is a computer path; default is the home. */
export interface RunSpec {
  command: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
  cwd?: ComputerPath;
}

export interface ExecOptions {
  /** Killed after this many milliseconds (default 60 s). */
  timeoutMs?: number;
  /** Output beyond this many bytes per stream is dropped and `truncated` is set (default 1 MiB). */
  maxOutputBytes?: number;
  stdin?: string;
}

export interface ExecResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
}

export interface ProcessExit {
  exitCode: number | null;
  signal: string | null;
}

/** A long-lived process with piped stdio (used for agents and ACP client terminals). */
export interface ComputerProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  /** Resolves once, when the process has exited and its streams are closed. */
  readonly exited: Promise<ProcessExit>;
  /** True until `exited` resolves. */
  readonly running: boolean;
  /** Kills the process and everything it started. Safe to call more than once. */
  kill(): void;
}

/** An interactive terminal session on a computer. */
export interface ComputerTerminal {
  /** True when backed by a real TTY. */
  readonly tty: boolean;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (exitCode: number | null) => void): void;
  close(): void;
}

export interface ReadResult {
  data: Uint8Array;
  sizeBytes: number;
  truncated: boolean;
}

/**
 * File access inside a computer. Every path is a computer path and is confined to what the
 * computer may reach; anything else is rejected with `PATH_OUTSIDE_COMPUTER`.
 */
export interface ComputerFiles {
  list(path: ComputerPath): Promise<FileEntry[]>;
  stat(path: ComputerPath): Promise<FileEntry>;
  read(path: ComputerPath, options: { maxBytes: number }): Promise<ReadResult>;
  /** Writes a whole file, creating parent folders. */
  write(path: ComputerPath, data: Uint8Array | string): Promise<void>;
  mkdir(path: ComputerPath): Promise<void>;
  rename(path: ComputerPath, newName: string): Promise<ComputerPath>;
  remove(path: ComputerPath): Promise<void>;
  /** Copies a file or folder of this machine into `directory`; returns the new computer path. */
  upload(hostPath: string, directory: ComputerPath): Promise<ComputerPath>;
  /** Copies a file or folder of the computer to `hostPath` on this machine. */
  download(path: ComputerPath, hostPath: string): Promise<void>;
}

/**
 * A bot's computer. Everything above this interface is unaware of the kind of computer.
 *
 * Path vocabulary: "computer paths" are what the person sees (see `ComputerPathSchema`).
 * "Agent paths" are what a program running in the computer sees; for a container they are the
 * same, for a local computer they are paths of this machine. Use `toAgentPath` and
 * `fromAgentPath` at the boundary with agents.
 */
export interface Computer {
  readonly id: string;
  readonly kind: ComputerKind;
  /** The bot's home as a computer path. */
  readonly homePath: ComputerPath;
  readonly files: ComputerFiles;

  state(): ComputerState;
  /** Creates whatever is missing (folder, container, volumes). Idempotent. */
  ensure(): Promise<void>;
  /** Ensures, then starts. Idempotent. */
  start(): Promise<void>;
  /** Stops every process started through this interface, then the computer. Idempotent. */
  stop(): Promise<void>;
  /** Runs a command to completion. */
  exec(spec: RunSpec, options?: ExecOptions): Promise<ExecResult>;
  /** Starts a long-lived process with piped stdio. */
  spawn(spec: RunSpec): Promise<ComputerProcess>;
  openTerminal(size: { cols: number; rows: number }): Promise<ComputerTerminal>;
  stats(): Promise<ComputerStats>;
  /** Stops and deletes the computer. With `eraseHome`, also the bot's files. */
  destroy(options: { eraseHome: boolean }): Promise<void>;
  /**
   * Called when a burst of work ended (a turn finished). A container computer on a rootful engine
   * hands files the bot created in shared folders back to the person here.
   */
  settle(): Promise<void>;
  /** When something last happened on the computer (for stopping idle computers). */
  lastActivityAt(): number;

  toAgentPath(path: ComputerPath): string;
  /** Rejects with `PATH_OUTSIDE_COMPUTER` when the agent path is not inside the computer. */
  fromAgentPath(agentPath: string): ComputerPath;
}
