import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  TarReader,
  entryHeader,
  extractToHost,
  packHostPath,
  type TarEntry,
} from '../../../../src/main/computers/container/tar';
import { removeDir } from '../harness';

async function collect(generator: AsyncGenerator<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of generator) parts.push(part);
  return Buffer.concat(parts);
}

describe('the tar writer and reader', () => {
  it('round-trips folders, long names and binary content', async () => {
    const source = mkdtempSync(path.join(tmpdir(), 'kozmo-tar-'));
    const long = `${'x'.repeat(150)}.bin`;
    mkdirSync(path.join(source, 'sub'));
    writeFileSync(path.join(source, 'sub', long), Buffer.from([0, 255, 1, 254]));
    writeFileSync(path.join(source, 'a.txt'), 'alpha');
    if (process.platform !== 'win32') symlinkSync('/etc/passwd', path.join(source, 'link'));
    const archive = await collect(packHostPath(source, 'top'));
    expect(archive.length % 512).toBe(0);
    const entries: TarEntry[] = [];
    const contents = new Map<string, Buffer[]>();
    const reader = new TarReader((entry) => {
      entries.push(entry);
      contents.set(entry.name, []);
      return Promise.resolve({
        write: (chunk) => void contents.get(entry.name)?.push(Buffer.from(chunk)),
        end: () => undefined,
      });
    });
    // Feed it in odd-sized chunks.
    for (let i = 0; i < archive.length; i += 333) reader.write(archive.subarray(i, i + 333));
    await new Promise<void>((resolve, reject) =>
      reader.end((error?: Error | null) => (error ? reject(error) : resolve())),
    );
    const names = entries.map((e) => `${e.type}:${e.name}`);
    expect(names).toContain('directory:top/');
    expect(names).toContain(`file:top/sub/${long}`);
    expect(Buffer.concat(contents.get(`top/sub/${long}`) ?? [])).toEqual(
      Buffer.from([0, 255, 1, 254]),
    );
    if (process.platform !== 'win32')
      expect(entries.find((e) => e.name === 'top/link')).toMatchObject({
        type: 'symlink',
        linkname: '/etc/passwd',
      });
    removeDir(source);
  });

  it('extracts to this machine without following links or leaving the destination', async () => {
    const destination = mkdtempSync(path.join(tmpdir(), 'kozmo-extract-'));
    const archive = Buffer.concat([
      entryHeader({ name: 'root', mode: 0o755, size: 0, mtime: 0, type: 'directory' }),
      entryHeader({ name: 'root/ok.txt', mode: 0o755, size: 2, mtime: 0, type: 'file' }),
      Buffer.from('ok'),
      Buffer.alloc(510),
      entryHeader({ name: 'root/../escape.txt', mode: 0o644, size: 1, mtime: 0, type: 'file' }),
      Buffer.from('x'),
      Buffer.alloc(511),
      entryHeader({
        name: 'root/evil',
        mode: 0o777,
        size: 0,
        mtime: 0,
        type: 'symlink',
        linkname: '/etc/shadow',
      }),
      entryHeader({ name: 'other/file', mode: 0o644, size: 1, mtime: 0, type: 'file' }),
      Buffer.from('y'),
      Buffer.alloc(511),
      Buffer.alloc(1024),
    ]);
    const target = path.join(destination, 'copy');
    const result = await extractToHost(Readable.from([archive]), 'root', target);
    expect(result).toEqual({ files: 1, skipped: 3 });
    expect(readFileSync(path.join(target, 'ok.txt'), 'utf8')).toBe('ok');
    expect(existsSync(path.join(destination, 'escape.txt'))).toBe(false);
    expect(existsSync(path.join(target, 'evil'))).toBe(false);
    removeDir(destination);
  });

  it('fails on an archive cut in the middle of a file', async () => {
    const destination = mkdtempSync(path.join(tmpdir(), 'kozmo-extract-'));
    const archive = Buffer.concat([
      entryHeader({ name: 'f', mode: 0o644, size: 100, mtime: 0, type: 'file' }),
      Buffer.from('short'),
    ]);
    await expect(
      extractToHost(Readable.from([archive]), 'f', path.join(destination, 'f')),
    ).rejects.toThrow(/ended/);
    removeDir(destination);
  });
});
