import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isInside } from '../paths';

/**
 * A small streaming tar (ustar + pax) writer and reader: enough to move files and folders into
 * and out of a container through `tar` running inside it. Only regular files, folders and
 * symbolic links are written; the reader never creates links or special files on this machine.
 */

const BLOCK = 512;

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, '0') + '\0';
}

function header(fields: {
  name: string;
  mode: number;
  size: number;
  mtime: number;
  type: '0' | '5' | '2' | 'x';
  linkname?: string;
}): Buffer {
  const block = Buffer.alloc(BLOCK);
  block.write(fields.name, 0, 100, 'utf8');
  block.write(octal(fields.mode & 0o7777, 8), 100, 8, 'ascii');
  block.write(octal(0, 8), 108, 8, 'ascii');
  block.write(octal(0, 8), 116, 8, 'ascii');
  block.write(octal(fields.size, 12), 124, 12, 'ascii');
  block.write(octal(Math.max(0, Math.floor(fields.mtime)), 12), 136, 12, 'ascii');
  block.write('        ', 148, 8, 'ascii');
  block.write(fields.type, 156, 1, 'ascii');
  if (fields.linkname) block.write(fields.linkname, 157, 100, 'utf8');
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  block.write('root', 265, 32, 'ascii');
  block.write('root', 297, 32, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(octal(sum, 7) + ' ', 148, 8, 'ascii');
  return block;
}

function padding(size: number): Buffer {
  const rest = size % BLOCK;
  return Buffer.alloc(rest === 0 ? 0 : BLOCK - rest);
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body) + 1;
  while (String(length).length + Buffer.byteLength(body) !== length) {
    length = String(length).length + Buffer.byteLength(body);
  }
  return `${length}${body}`;
}

/** Header blocks for one entry, with a pax header when the name or link does not fit. */
export function entryHeader(entry: {
  name: string;
  mode: number;
  size: number;
  mtime: number;
  type: 'file' | 'directory' | 'symlink';
  linkname?: string;
}): Buffer {
  const type = entry.type === 'file' ? '0' : entry.type === 'directory' ? '5' : '2';
  const name =
    entry.type === 'directory' && !entry.name.endsWith('/') ? `${entry.name}/` : entry.name;
  const parts: Buffer[] = [];
  const needsPax = Buffer.byteLength(name) > 100 || Buffer.byteLength(entry.linkname ?? '') > 100;
  if (needsPax) {
    let records = paxRecord('path', name);
    if (entry.linkname) records += paxRecord('linkpath', entry.linkname);
    const data = Buffer.from(records, 'utf8');
    parts.push(
      header({ name: 'PaxHeader', mode: 0o644, size: data.length, mtime: entry.mtime, type: 'x' }),
      data,
      padding(data.length),
    );
  }
  parts.push(
    header({
      name: needsPax ? name.slice(0, 99) : name,
      mode: entry.mode,
      size: entry.type === 'file' ? entry.size : 0,
      mtime: entry.mtime,
      type,
      ...(entry.linkname
        ? { linkname: needsPax ? entry.linkname.slice(0, 99) : entry.linkname }
        : {}),
    }),
  );
  return Buffer.concat(parts);
}

/**
 * Packs a file or folder of this machine as a tar stream whose top entry is `name`. Symbolic
 * links are stored as links (never followed), sockets and devices are skipped.
 */
export async function* packHostPath(hostPath: string, name: string): AsyncGenerator<Buffer> {
  const walk = async function* (absolute: string, relative: string): AsyncGenerator<Buffer> {
    const stat = await fs.lstat(absolute);
    const mtime = stat.mtimeMs / 1000;
    if (stat.isSymbolicLink()) {
      yield entryHeader({
        name: relative,
        mode: 0o777,
        size: 0,
        mtime,
        type: 'symlink',
        linkname: await fs.readlink(absolute),
      });
      return;
    }
    if (stat.isDirectory()) {
      yield entryHeader({ name: relative, mode: stat.mode, size: 0, mtime, type: 'directory' });
      const names = (await fs.readdir(absolute)).sort();
      for (const child of names) yield* walk(path.join(absolute, child), `${relative}/${child}`);
      return;
    }
    if (!stat.isFile()) return;
    yield entryHeader({ name: relative, mode: stat.mode, size: stat.size, mtime, type: 'file' });
    let written = 0;
    for await (const chunk of createReadStream(absolute)) {
      const buffer = chunk as Buffer;
      // A file that grows while it is read is cut at its size in the header.
      const take = buffer.subarray(0, Math.max(0, stat.size - written));
      written += take.length;
      if (take.length > 0) yield take;
      if (written >= stat.size) break;
    }
    if (written < stat.size) yield Buffer.alloc(stat.size - written);
    yield padding(stat.size);
  };
  yield* walk(hostPath, name);
  yield Buffer.alloc(BLOCK * 2);
}

export interface TarEntry {
  name: string;
  type: 'file' | 'directory' | 'symlink' | 'other';
  mode: number;
  size: number;
  linkname: string;
}

function readString(block: Buffer, offset: number, length: number): string {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? length : end).toString('utf8');
}

function readOctal(block: Buffer, offset: number, length: number): number {
  const first = block[offset] ?? 0;
  if (first & 0x80) {
    // Base-256 encoding for large numbers.
    let value = 0;
    for (let i = offset + 1; i < offset + length; i++) value = value * 256 + (block[i] ?? 0);
    return value;
  }
  const text = readString(block, offset, length).trim();
  return text === '' ? 0 : parseInt(text, 8);
}

function parsePax(data: Buffer): Record<string, string> {
  const result: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) break;
    const length = Number(data.subarray(offset, space).toString('ascii'));
    if (!Number.isFinite(length) || length <= 0) break;
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) result[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return result;
}

/**
 * A streaming tar reader. Calls `onEntry` for every entry with a function that receives its
 * content chunks; content is delivered in order, and the next entry starts after the previous
 * one's `onEnd`.
 */
export class TarReader extends Writable {
  #buffer: Buffer = Buffer.alloc(0);
  #state: 'header' | 'data' | 'padding' | 'meta' | 'done' = 'header';
  #remaining = 0;
  #pad = 0;
  #meta: { kind: 'pax' | 'longname' | 'longlink'; chunks: Buffer[] } | null = null;
  #pax: Record<string, string> = {};
  #longName: string | null = null;
  #longLink: string | null = null;
  #current: { entry: TarEntry; sink: EntrySink } | null = null;
  readonly #onEntry: (entry: TarEntry) => Promise<EntrySink>;

  constructor(onEntry: (entry: TarEntry) => Promise<EntrySink>) {
    super();
    this.#onEntry = onEntry;
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    this.#drain().then(
      () => callback(),
      (error: unknown) => callback(error as Error),
    );
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (this.#current) {
      callback(new Error('Archive ended in the middle of an entry'));
      return;
    }
    callback();
  }

  async #drain(): Promise<void> {
    for (;;) {
      if (this.#state === 'done') {
        this.#buffer = Buffer.alloc(0);
        return;
      }
      if (this.#state === 'header') {
        if (this.#buffer.length < BLOCK) return;
        const block = this.#buffer.subarray(0, BLOCK);
        this.#buffer = this.#buffer.subarray(BLOCK);
        if (block.every((b) => b === 0)) {
          this.#state = 'done';
          continue;
        }
        const typeFlag = String.fromCharCode(block[156] ?? 48);
        const size = readOctal(block, 124, 12);
        if (typeFlag === 'x' || typeFlag === 'L' || typeFlag === 'K') {
          this.#meta = {
            kind: typeFlag === 'x' ? 'pax' : typeFlag === 'L' ? 'longname' : 'longlink',
            chunks: [],
          };
          this.#remaining = size;
          this.#pad = (BLOCK - (size % BLOCK)) % BLOCK;
          this.#state = 'meta';
          continue;
        }
        if (typeFlag === 'g') {
          this.#meta = null;
          this.#remaining = size;
          this.#pad = (BLOCK - (size % BLOCK)) % BLOCK;
          this.#state = 'meta';
          continue;
        }
        const prefix = readString(block, 345, 155);
        const rawName = readString(block, 0, 100);
        const name =
          this.#pax['path'] ?? this.#longName ?? (prefix ? `${prefix}/${rawName}` : rawName);
        const linkname = this.#pax['linkpath'] ?? this.#longLink ?? readString(block, 157, 100);
        const entrySize = this.#pax['size'] !== undefined ? Number(this.#pax['size']) : size;
        this.#pax = {};
        this.#longName = null;
        this.#longLink = null;
        const type: TarEntry['type'] =
          typeFlag === '0' || typeFlag === '\0' || typeFlag === '7'
            ? 'file'
            : typeFlag === '5'
              ? 'directory'
              : typeFlag === '2'
                ? 'symlink'
                : 'other';
        const entry: TarEntry = {
          name,
          type,
          mode: readOctal(block, 100, 8),
          size: type === 'file' ? entrySize : 0,
          linkname,
        };
        const sink = await this.#onEntry(entry);
        this.#current = { entry, sink };
        this.#remaining = entrySize;
        this.#pad = (BLOCK - (entrySize % BLOCK)) % BLOCK;
        this.#state = 'data';
        if (entrySize === 0) await this.#endEntry();
        continue;
      }
      if (this.#state === 'meta' || this.#state === 'data') {
        if (this.#remaining > 0) {
          if (this.#buffer.length === 0) return;
          const take = this.#buffer.subarray(0, Math.min(this.#remaining, this.#buffer.length));
          this.#buffer = this.#buffer.subarray(take.length);
          this.#remaining -= take.length;
          if (this.#state === 'meta') this.#meta?.chunks.push(Buffer.from(take));
          else if (this.#current) await this.#current.sink.write(take);
          if (this.#remaining > 0) return;
        }
        if (this.#state === 'meta') {
          const meta = this.#meta;
          if (meta) {
            const data = Buffer.concat(meta.chunks);
            if (meta.kind === 'pax') this.#pax = parsePax(data);
            else if (meta.kind === 'longname') this.#longName = readString(data, 0, data.length);
            else this.#longLink = readString(data, 0, data.length);
          }
          this.#meta = null;
        } else await this.#endEntry();
        this.#state = 'padding';
        continue;
      }
      // padding
      if (this.#pad > 0) {
        const take = Math.min(this.#pad, this.#buffer.length);
        this.#buffer = this.#buffer.subarray(take);
        this.#pad -= take;
        if (this.#pad > 0) return;
      }
      this.#state = 'header';
    }
  }

  async #endEntry(): Promise<void> {
    const current = this.#current;
    this.#current = null;
    if (current) await current.sink.end();
  }
}

export interface EntrySink {
  write(chunk: Buffer): Promise<void> | void;
  end(): Promise<void> | void;
}

const discard: EntrySink = { write: () => undefined, end: () => undefined };

/**
 * Extracts a tar stream into `destination` on this machine. The archive's top entry `root` is
 * renamed to `destination` itself. Entries that would land outside `destination`, links and
 * special files are skipped and counted; files get mode 0644 (0755 when executable) and folders
 * 0755, whatever the archive says.
 */
export async function extractToHost(
  source: NodeJS.ReadableStream,
  root: string,
  destination: string,
): Promise<{ files: number; skipped: number }> {
  const result = { files: 0, skipped: 0 };
  const resolvedDestination = path.resolve(destination);
  const reader = new TarReader(async (entry) => {
    const name = entry.name.replace(/^\.\//, '').replace(/\/+$/, '');
    if (name !== root && !name.startsWith(`${root}/`)) {
      result.skipped++;
      return discard;
    }
    const rest = name.slice(root.length).replace(/^\//, '');
    const segments = rest === '' ? [] : rest.split('/');
    if (segments.some((s) => s === '..' || s === '' || s === '.')) {
      result.skipped++;
      return discard;
    }
    const target = path.join(resolvedDestination, ...segments);
    if (!isInside(resolvedDestination, target)) {
      result.skipped++;
      return discard;
    }
    if (entry.type === 'directory') {
      await fs.mkdir(target, { recursive: true, mode: 0o755 });
      return discard;
    }
    if (entry.type !== 'file') {
      result.skipped++;
      return discard;
    }
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
    // Never write through something already there that is a link.
    const existing = await fs.lstat(target).catch(() => null);
    if (existing?.isSymbolicLink()) await fs.unlink(target);
    const handle = await fs.open(target, 'w', entry.mode & 0o111 ? 0o755 : 0o644);
    result.files++;
    return {
      write: async (chunk) => {
        await handle.write(chunk);
      },
      end: () => handle.close(),
    };
  });
  await pipeline(source, reader);
  return result;
}
