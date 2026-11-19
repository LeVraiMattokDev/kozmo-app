import path from 'node:path';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { KozmoError } from '../../../shared/errors';
import { ComputerPathSchema, type ComputerPath, type FileEntry } from '../../../shared/model';
import type { ComputerFiles, ReadResult } from '../computer';
import { computerPathSegments, joinComputerPath } from '../paths';
import { ContainerProcess, execToCompletion, type ExecTarget } from './exec';
import { extractToHost, packHostPath } from './tar';

/** Node.js from the read-only tools volume: the bot cannot replace it. */
export const TOOLS_NODE = '/opt/kozmo/bin/node';

/**
 * File operations run inside the computer by a small script on the tools volume's Node.js, so
 * they see exactly what the bot sees (its own symlinks resolve inside the container, never on
 * this machine). Answers are JSON on stdout and are validated: the bot is root in its computer
 * and its files are untrusted.
 */
export const FILES_HELPER = String.raw`
const fs = require('fs'), path = require('path');
const [op, ...a] = process.argv.slice(1);
const out = (o) => process.stdout.write(JSON.stringify(o));
const kind = (st) => st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other';
const entry = (p, name) => { const st = fs.lstatSync(p); return { name, type: kind(st), size: st.isFile() ? st.size : 0, mtime: Math.floor(st.mtimeMs) }; };
const err = (code, message) => Object.assign(new Error(message), { code });
try {
  if (op === 'list') {
    const st = fs.statSync(a[0]);
    if (!st.isDirectory()) throw err('ENOTDIR', 'not a folder');
    const entries = [];
    for (const n of fs.readdirSync(a[0])) { try { entries.push(entry(path.join(a[0], n), n)); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
    out({ entries });
  } else if (op === 'stat') {
    out({ entry: entry(a[0], path.basename(a[0]) || '/') });
  } else if (op === 'read') {
    const fd = fs.openSync(a[0], 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw err('EISDIR', 'not a file');
    const len = Math.min(st.size, Number(a[1]));
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) { const n = fs.readSync(fd, buf, off, len - off, off); if (n === 0) break; off += n; }
    process.stdout.write(JSON.stringify({ size: st.size, length: off }) + '\n');
    process.stdout.write(buf.subarray(0, off));
  } else if (op === 'write') {
    fs.mkdirSync(path.dirname(a[0]), { recursive: true });
    const data = fs.readFileSync(0);
    const st = fs.statSync(a[0], { throwIfNoEntry: false });
    if (st && st.isDirectory()) throw err('EISDIR', 'a folder');
    fs.writeFileSync(a[0], data);
    if (a[1]) fs.chmodSync(a[0], parseInt(a[1], 8));
    out({ ok: true });
  } else if (op === 'mkdir') {
    const st = fs.statSync(a[0], { throwIfNoEntry: false });
    if (st && !st.isDirectory()) throw err('EEXIST', 'exists');
    fs.mkdirSync(a[0], { recursive: true });
    out({ ok: true });
  } else if (op === 'rename') {
    fs.lstatSync(a[0]);
    if (fs.lstatSync(a[1], { throwIfNoEntry: false })) throw err('EEXIST', 'exists');
    fs.renameSync(a[0], a[1]);
    out({ ok: true });
  } else if (op === 'remove') {
    fs.lstatSync(a[0]);
    fs.rmSync(a[0], { recursive: true, force: false });
    out({ ok: true });
  } else if (op === 'absent') {
    if (fs.lstatSync(a[0], { throwIfNoEntry: false })) throw err('EEXIST', 'exists');
    fs.mkdirSync(path.dirname(a[0]), { recursive: true });
    out({ ok: true });
  } else throw err('EINVAL', 'unknown operation');
} catch (e) {
  process.stdout.write(JSON.stringify({ error: String(e.code || 'EIO'), message: String(e.message).slice(0, 500) }));
}
`;

const ErrorAnswer = z.object({ error: z.string().max(50), message: z.string().max(1000) });
const EntryAnswer = z.object({
  name: z.string().min(1).max(1024),
  type: z.enum(['file', 'directory', 'symlink', 'other']),
  size: z.number().int().nonnegative(),
  mtime: z.number().int(),
});
const ListAnswer = z.object({ entries: z.array(EntryAnswer).max(100_000) });
const StatAnswer = z.object({ entry: EntryAnswer });
const OkAnswer = z.object({ ok: z.literal(true) });
const ReadHeader = z.object({
  size: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
});

/** Places that must not be removed or renamed: the roots of what is mounted into the computer. */
function isProtected(p: ComputerPath): boolean {
  const segments = computerPathSegments(p);
  if (segments.length === 0) return true;
  const [first, second] = segments;
  if (
    segments.length === 1 &&
    (first === 'root' || first === 'shared' || first === 'opt' || first === 'run')
  )
    return true;
  if (first === 'shared' && segments.length === 2) return true;
  if (first === 'opt' && (second === 'kozmo' || second?.startsWith('kozmo-auth'))) return true;
  return false;
}

function mapError(answer: z.infer<typeof ErrorAnswer>): KozmoError {
  const detail = `${answer.error}: ${answer.message}`;
  switch (answer.error) {
    case 'ENOENT':
    case 'ENOTDIR':
      return new KozmoError('FILE_NOT_FOUND', undefined, { detail });
    case 'EEXIST':
    case 'ENOTEMPTY':
      return new KozmoError('FILE_EXISTS', undefined, { detail });
    case 'EISDIR':
      return new KozmoError('FILE_NOT_FOUND', 'That is a folder, not a file.', { detail });
    case 'EROFS':
      return new KozmoError('FILE_NOT_FOUND', 'That folder is read-only.', { detail });
    case 'EACCES':
    case 'EPERM':
      return new KozmoError('FILE_NOT_FOUND', 'Kozmo is not allowed to change that.', { detail });
    default:
      return new KozmoError('INTERNAL', undefined, { detail });
  }
}

/** Normalises a computer path ("/a/./b/" → "/a/b"), rejecting anything invalid. */
export function normalizeContainerPath(p: string): ComputerPath {
  return joinComputerPath(...computerPathSegments(p));
}

export class ContainerFiles implements ComputerFiles {
  readonly #target: () => Promise<ExecTarget>;

  constructor(target: () => Promise<ExecTarget>) {
    this.#target = target;
  }

  async #run<T>(schema: z.ZodType<T>, args: readonly string[], stdin?: Buffer): Promise<T> {
    const result = await execToCompletion(
      await this.#target(),
      { command: TOOLS_NODE, args: ['-e', FILES_HELPER, ...args], env: {}, cwd: '/' },
      {
        timeoutMs: 120_000,
        maxOutputBytes: 64 * 1024 * 1024,
        ...(stdin ? { stdinData: stdin } : {}),
      },
    );
    return parseAnswer(schema, result.stdout, result.stderr, result.exitCode);
  }

  async list(p: ComputerPath): Promise<FileEntry[]> {
    const dir = normalizeContainerPath(p);
    const answer = await this.#run(ListAnswer, ['list', dir]);
    const base = computerPathSegments(dir);
    const entries: FileEntry[] = [];
    for (const e of answer.entries) {
      // A name the computer path rules reject (for example containing a backslash) is skipped.
      const candidate = joinComputerPath(...base, e.name);
      if (!ComputerPathSchema.safeParse(candidate).success || e.name.includes('/')) continue;
      entries.push({
        name: e.name,
        path: candidate,
        type: e.type,
        sizeBytes: e.size,
        modifiedAt: Math.max(0, e.mtime),
      });
    }
    return entries.sort((a, b) => {
      const ad = a.type === 'directory' ? 0 : 1;
      const bd = b.type === 'directory' ? 0 : 1;
      return ad - bd || a.name.localeCompare(b.name);
    });
  }

  async stat(p: ComputerPath): Promise<FileEntry> {
    const normalized = normalizeContainerPath(p);
    const { entry } = await this.#run(StatAnswer, ['stat', normalized]);
    return {
      name: entry.name,
      path: normalized,
      type: entry.type,
      sizeBytes: entry.size,
      modifiedAt: Math.max(0, entry.mtime),
    };
  }

  async read(p: ComputerPath, options: { maxBytes: number }): Promise<ReadResult> {
    const normalized = normalizeContainerPath(p);
    const result = await execToCompletion(
      await this.#target(),
      {
        command: TOOLS_NODE,
        args: ['-e', FILES_HELPER, 'read', normalized, String(options.maxBytes)],
        env: {},
        cwd: '/',
      },
      { timeoutMs: 120_000, maxOutputBytes: options.maxBytes + 4096 },
    );
    const bytes = result.stdoutBytes;
    const newline = bytes.indexOf(0x0a);
    if (newline < 0) return parseAnswer(z.never(), result.stdout, result.stderr, result.exitCode);
    const header = ReadHeader.safeParse(safeJson(bytes.subarray(0, newline).toString('utf8')));
    if (!header.success) throw new KozmoError('INTERNAL', undefined, { detail: 'Bad read header' });
    const data = bytes.subarray(newline + 1, newline + 1 + header.data.length);
    return {
      data: new Uint8Array(data),
      sizeBytes: header.data.size,
      truncated: header.data.size > data.length,
    };
  }

  async write(p: ComputerPath, data: Uint8Array | string, mode?: number): Promise<void> {
    const normalized = normalizeContainerPath(p);
    if (computerPathSegments(normalized).length === 0) throw new KozmoError('FILE_EXISTS');
    const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
    await this.#run(
      OkAnswer,
      ['write', normalized, ...(mode !== undefined ? [mode.toString(8)] : [])],
      buffer,
    );
  }

  async mkdir(p: ComputerPath): Promise<void> {
    await this.#run(OkAnswer, ['mkdir', normalizeContainerPath(p)]);
  }

  async rename(p: ComputerPath, newName: string): Promise<ComputerPath> {
    const normalized = normalizeContainerPath(p);
    if (isProtected(normalized))
      throw new KozmoError('PATH_OUTSIDE_COMPUTER', 'This folder cannot be renamed.');
    if (newName === '.' || newName === '..' || /[/\\\0]/.test(newName))
      throw new KozmoError('VALIDATION');
    const segments = computerPathSegments(normalized);
    const destination = joinComputerPath(...segments.slice(0, -1), newName);
    await this.#run(OkAnswer, ['rename', normalized, destination]);
    return destination;
  }

  async remove(p: ComputerPath): Promise<void> {
    const normalized = normalizeContainerPath(p);
    if (isProtected(normalized)) {
      throw new KozmoError(
        'PATH_OUTSIDE_COMPUTER',
        'This folder is part of the computer and cannot be deleted.',
      );
    }
    await this.#run(OkAnswer, ['remove', normalized]);
  }

  async upload(hostPath: string, directory: ComputerPath): Promise<ComputerPath> {
    const dir = normalizeContainerPath(directory);
    const name = path.basename(hostPath);
    const destination = joinComputerPath(...computerPathSegments(dir), name);
    await this.#run(OkAnswer, ['absent', destination]);
    const result = await execToCompletion(
      await this.#target(),
      {
        command: 'tar',
        args: ['-x', '--no-same-owner', '--no-same-permissions', '-C', dir, '-f', '-'],
        env: {},
        cwd: '/',
      },
      { timeoutMs: 60 * 60_000, stdinData: Readable.from(packHostPath(hostPath, name)) },
    );
    if (result.exitCode !== 0) {
      throw new KozmoError('FILE_NOT_FOUND', 'The upload could not be written into the computer.', {
        detail: `tar exited ${result.exitCode}: ${result.stderr.slice(0, 500)}`,
      });
    }
    return destination;
  }

  async download(p: ComputerPath, hostPath: string): Promise<void> {
    const normalized = normalizeContainerPath(p);
    const segments = computerPathSegments(normalized);
    const name = segments[segments.length - 1];
    if (name === undefined)
      throw new KozmoError('FILE_NOT_FOUND', 'The whole computer cannot be downloaded.');
    const parent = joinComputerPath(...segments.slice(0, -1));
    await this.stat(normalized);
    const proc = await ContainerProcess.start(await this.#target(), {
      command: 'tar',
      args: ['-c', '-C', parent, '-f', '-', '--', name],
      env: {},
      cwd: '/',
    });
    proc.stdin.end();
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });
    try {
      await extractToHost(proc.stdout, name, hostPath);
    } catch (error) {
      proc.kill();
      throw new KozmoError('FILE_NOT_FOUND', 'The download could not be completed.', {
        detail: `${error instanceof Error ? error.message : String(error)} ${stderr}`,
        cause: error,
      });
    }
    const exit = await proc.exited;
    if (exit.exitCode !== 0) {
      throw new KozmoError('FILE_NOT_FOUND', 'Some files could not be read from the computer.', {
        detail: `tar exited ${exit.exitCode}: ${stderr}`,
      });
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseAnswer<T>(
  schema: z.ZodType<T>,
  stdout: string,
  stderr: string,
  exitCode: number | null,
): T {
  const parsed = safeJson(stdout);
  const error = ErrorAnswer.safeParse(parsed);
  if (error.success) throw mapError(error.data);
  const answer = schema.safeParse(parsed);
  if (answer.success) return answer.data;
  throw new KozmoError(
    'COMPUTER_UNAVAILABLE',
    'Kozmo could not reach the files of this computer.',
    {
      detail: `File helper exited ${exitCode}: ${stdout.slice(0, 300)} ${stderr.slice(0, 500)}`,
    },
  );
}
