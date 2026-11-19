import { promises as fs, type Dirent, type Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { KozmoError, describeError } from '../../shared/errors';
import type { ComputerPath, ComputerState, ComputerStats, FileEntry } from '../../shared/model';
import type {
  Computer,
  ComputerFiles,
  ComputerProcess,
  ComputerTerminal,
  ExecOptions,
  ExecResult,
  ReadResult,
  RunSpec,
} from './computer';
import {
  computerPathBase,
  computerPathParent,
  computerPathSegments,
  confine,
  hostToComputerPath,
  isMissing,
  joinComputerPath,
} from './paths';
import { execHost, spawnHostProcess } from './process';

export interface LocalComputerOptions {
  id: string;
  /** The folder on this machine that is the computer. */
  root: string;
  /** True when Kozmo created the folder, so `destroy({ eraseHome: true })` may delete it. */
  ownsRoot: boolean;
  /** Called whenever the state changes. */
  onStateChange?: (state: ComputerState) => void;
}

/**
 * A folder on this machine. Programs run as the person with no isolation: the only guarantee is
 * that Kozmo's own file operations stay inside the folder. `/` in computer paths is the folder,
 * which is also the bot's home.
 */
export class LocalComputer implements Computer {
  readonly id: string;
  readonly kind = 'local' as const;
  readonly homePath: ComputerPath = '/';
  readonly files: ComputerFiles;

  readonly #root: string;
  readonly #ownsRoot: boolean;
  readonly #onStateChange: ((state: ComputerState) => void) | undefined;
  #rootReal: string | null = null;
  #state: ComputerState = 'missing';
  readonly #processes = new Set<ComputerProcess>();

  constructor(options: LocalComputerOptions) {
    this.id = options.id;
    this.#root = path.resolve(options.root);
    this.#ownsRoot = options.ownsRoot;
    this.#onStateChange = options.onStateChange;
    this.files = new LocalFiles(() => this.#requireRoot());
  }

  #setState(state: ComputerState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#onStateChange?.(state);
  }

  #requireRoot(): string {
    if (this.#rootReal === null) {
      throw new KozmoError('COMPUTER_UNAVAILABLE', undefined, { detail: 'ensure() not called' });
    }
    return this.#rootReal;
  }

  state(): ComputerState {
    return this.#state;
  }

  async ensure(): Promise<void> {
    if (this.#rootReal !== null) return;
    try {
      if (this.#ownsRoot) await fs.mkdir(this.#root, { recursive: true });
      const stat = await fs.stat(this.#root);
      if (!stat.isDirectory()) throw new Error('Not a directory');
      this.#rootReal = await fs.realpath(this.#root);
    } catch (error) {
      this.#setState('error');
      throw new KozmoError('COMPUTER_UNAVAILABLE', 'This bot’s folder is missing or unreadable.', {
        detail: describeError(error),
        cause: error,
      });
    }
    if (this.#state === 'missing' || this.#state === 'error') this.#setState('stopped');
  }

  async start(): Promise<void> {
    await this.ensure();
    this.#setState('running');
  }

  async stop(): Promise<void> {
    const running = [...this.#processes];
    for (const proc of running) proc.kill();
    await Promise.all(running.map((p) => p.exited));
    if (this.#rootReal !== null) this.#setState('stopped');
  }

  async #hostCwd(cwd: ComputerPath | undefined): Promise<string> {
    const root = this.#requireRoot();
    const target = await confine(root, cwd ?? this.homePath, { follow: true });
    if (!target.exists) throw new KozmoError('FILE_NOT_FOUND');
    return target.hostPath;
  }

  #env(extra: Readonly<Record<string, string>> | undefined): NodeJS.ProcessEnv {
    return { ...process.env, ...extra };
  }

  async exec(spec: RunSpec, options?: ExecOptions): Promise<ExecResult> {
    await this.start();
    return execHost(
      {
        command: spec.command,
        args: spec.args,
        cwd: await this.#hostCwd(spec.cwd),
        env: this.#env(spec.env),
      },
      options,
    );
  }

  async spawn(spec: RunSpec): Promise<ComputerProcess> {
    await this.start();
    const proc = await spawnHostProcess(
      {
        command: spec.command,
        args: spec.args,
        cwd: await this.#hostCwd(spec.cwd),
        env: this.#env(spec.env),
      },
      'AGENT_START_FAILED',
    );
    this.#processes.add(proc);
    void proc.exited.then(() => this.#processes.delete(proc));
    return proc;
  }

  async openTerminal(): Promise<ComputerTerminal> {
    // No PTY module (see docs/ARCHITECTURE.md): a local terminal is a shell with piped stdio.
    const shell =
      process.platform === 'win32'
        ? { command: process.env['ComSpec'] ?? 'cmd.exe', args: ['/q'] }
        : { command: process.env['SHELL'] ?? '/bin/sh', args: [] };
    const proc = await this.spawn({ command: shell.command, args: shell.args });
    return pipedTerminal(proc);
  }

  stats(): Promise<ComputerStats> {
    return Promise.resolve({
      computerId: this.id,
      cpuPercent: null,
      memoryBytes: null,
      memoryLimitBytes: null,
      diskBytes: null,
      processCount: this.#processes.size,
    });
  }

  async destroy(options: { eraseHome: boolean }): Promise<void> {
    await this.stop();
    if (options.eraseHome && this.#ownsRoot) {
      await fs.rm(this.#root, { recursive: true, force: true });
    }
    this.#rootReal = null;
    this.#setState('missing');
  }

  settle(): Promise<void> {
    // Files in a local computer already belong to the person.
    return Promise.resolve();
  }

  lastActivityAt(): number {
    return Date.now();
  }

  toAgentPath(p: ComputerPath): string {
    const root = this.#requireRoot();
    return path.join(root, ...computerPathSegments(p));
  }

  fromAgentPath(agentPath: string): ComputerPath {
    const root = this.#requireRoot();
    // Accept the folder as configured and as resolved (macOS /var vs /private/var).
    return hostToComputerPath([root, this.#root], agentPath);
  }
}

function pipedTerminal(proc: ComputerProcess): ComputerTerminal {
  const dataListeners: ((data: string) => void)[] = [];
  const exitListeners: ((code: number | null) => void)[] = [];
  const emit = (chunk: Buffer): void => {
    const text = chunk.toString('utf8');
    for (const l of dataListeners) l(text);
  };
  proc.stdout.on('data', emit);
  proc.stderr.on('data', emit);
  void proc.exited.then((exit) => {
    for (const l of exitListeners) l(exit.exitCode);
  });
  return {
    tty: false,
    write(data) {
      if (proc.running) proc.stdin.write(data);
    },
    resize() {
      // A piped shell has no window size.
    },
    onData(listener) {
      dataListeners.push(listener);
    },
    onExit(listener) {
      exitListeners.push(listener);
    },
    close() {
      proc.kill();
    },
  };
}

function entryType(stat: Stats | Dirent): FileEntry['type'] {
  if (stat.isSymbolicLink()) return 'symlink';
  if (stat.isDirectory()) return 'directory';
  if (stat.isFile()) return 'file';
  return 'other';
}

class LocalFiles implements ComputerFiles {
  readonly #root: () => string;

  constructor(root: () => string) {
    this.#root = root;
  }

  async #existing(p: ComputerPath, follow = true): Promise<string> {
    const target = await confine(this.#root(), p, { follow });
    if (!target.exists) throw new KozmoError('FILE_NOT_FOUND');
    return target.hostPath;
  }

  async list(p: ComputerPath): Promise<FileEntry[]> {
    const dir = await this.#existing(p);
    let dirents: Dirent[];
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      throw mapFsError(error);
    }
    const base = computerPathSegments(p);
    const entries: FileEntry[] = [];
    for (const dirent of dirents) {
      let stat: Stats;
      try {
        stat = await fs.lstat(path.join(dir, dirent.name));
      } catch (error) {
        if (isMissing(error)) continue; // Deleted while listing.
        throw mapFsError(error);
      }
      entries.push({
        name: dirent.name,
        path: joinComputerPath(...base, dirent.name),
        type: entryType(stat),
        sizeBytes: stat.isFile() ? stat.size : 0,
        modifiedAt: Math.floor(stat.mtimeMs),
      });
    }
    return entries.sort((a, b) => {
      const ad = a.type === 'directory' ? 0 : 1;
      const bd = b.type === 'directory' ? 0 : 1;
      return ad - bd || a.name.localeCompare(b.name);
    });
  }

  async stat(p: ComputerPath): Promise<FileEntry> {
    const host = await this.#existing(p, false);
    const stat = await fs.lstat(host).catch((error: unknown) => {
      throw mapFsError(error);
    });
    return {
      name: computerPathBase(p) || '/',
      path: joinComputerPath(...computerPathSegments(p)),
      type: entryType(stat),
      sizeBytes: stat.isFile() ? stat.size : 0,
      modifiedAt: Math.floor(stat.mtimeMs),
    };
  }

  async read(p: ComputerPath, options: { maxBytes: number }): Promise<ReadResult> {
    const host = await this.#existing(p);
    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(host, 'r');
      const stat = await handle.stat();
      if (!stat.isFile()) throw new KozmoError('FILE_NOT_FOUND', 'That is a folder, not a file.');
      const length = Math.min(stat.size, options.maxBytes);
      const buffer = Buffer.alloc(length);
      let offset = 0;
      while (offset < length) {
        const { bytesRead } = await handle.read(buffer, offset, length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      return {
        data: buffer.subarray(0, offset),
        sizeBytes: stat.size,
        truncated: stat.size > offset,
      };
    } catch (error) {
      throw mapFsError(error);
    } finally {
      await handle?.close();
    }
  }

  async write(p: ComputerPath, data: Uint8Array | string): Promise<void> {
    if (computerPathSegments(p).length === 0) throw new KozmoError('FILE_EXISTS');
    await this.mkdir(computerPathParent(p));
    const target = await confine(this.#root(), p, { follow: true });
    try {
      await fs.writeFile(target.hostPath, data);
    } catch (error) {
      throw mapFsError(error);
    }
  }

  async mkdir(p: ComputerPath): Promise<void> {
    const segments = computerPathSegments(p);
    // Create one level at a time so every level is confined before it is created.
    for (let i = 1; i <= segments.length; i++) {
      const partial = joinComputerPath(...segments.slice(0, i));
      const target = await confine(this.#root(), partial, { follow: true });
      if (target.exists) {
        const stat = await fs.stat(target.hostPath);
        if (!stat.isDirectory()) throw new KozmoError('FILE_EXISTS');
        continue;
      }
      try {
        await fs.mkdir(target.hostPath);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
          throw mapFsError(error);
        }
      }
    }
  }

  async rename(p: ComputerPath, newName: string): Promise<ComputerPath> {
    const from = await this.#existing(p, false);
    const destination = joinComputerPath(...computerPathSegments(computerPathParent(p)), newName);
    const to = await confine(this.#root(), destination, { follow: false });
    if (to.exists) throw new KozmoError('FILE_EXISTS');
    try {
      await fs.rename(from, to.hostPath);
    } catch (error) {
      throw mapFsError(error);
    }
    return destination;
  }

  async remove(p: ComputerPath): Promise<void> {
    if (computerPathSegments(p).length === 0) {
      throw new KozmoError('PATH_OUTSIDE_COMPUTER', 'The home folder itself cannot be deleted.');
    }
    // Do not follow: deleting a symlink removes the link, never its target.
    const host = await this.#existing(p, false);
    try {
      await fs.rm(host, { recursive: true, force: false });
    } catch (error) {
      throw mapFsError(error);
    }
  }

  async upload(hostPath: string, directory: ComputerPath): Promise<ComputerPath> {
    const name = path.basename(hostPath);
    const destination = joinComputerPath(...computerPathSegments(directory), name);
    await this.mkdir(directory);
    const target = await confine(this.#root(), destination, { follow: false });
    if (target.exists) throw new KozmoError('FILE_EXISTS');
    try {
      await fs.cp(hostPath, target.hostPath, {
        recursive: true,
        errorOnExist: true,
        force: false,
        verbatimSymlinks: true,
      });
    } catch (error) {
      throw mapFsError(error);
    }
    return destination;
  }

  async download(p: ComputerPath, hostPath: string): Promise<void> {
    const source = await this.#existing(p);
    try {
      await fs.cp(source, hostPath, { recursive: true, force: true, verbatimSymlinks: true });
    } catch (error) {
      throw mapFsError(error);
    }
  }
}

function mapFsError(error: unknown): KozmoError {
  if (error instanceof KozmoError) return error;
  if (isMissing(error)) return new KozmoError('FILE_NOT_FOUND');
  if (typeof error === 'object' && error !== null && 'code' in error) {
    if (error.code === 'EEXIST') return new KozmoError('FILE_EXISTS');
    if (error.code === 'EISDIR') return new KozmoError('FILE_NOT_FOUND', 'That is a folder.');
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      return new KozmoError('FILE_NOT_FOUND', 'Kozmo is not allowed to open that.', {
        detail: describeError(error),
      });
    }
  }
  return new KozmoError('INTERNAL', undefined, { detail: describeError(error), cause: error });
}
