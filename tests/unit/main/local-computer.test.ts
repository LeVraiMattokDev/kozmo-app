import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, type TestContext } from 'vitest';
import { LocalComputer } from '../../../src/main/computers/local';
import { computerPathSegments } from '../../../src/main/computers/paths';

let base: string;
let root: string;
let outside: string;
let computer: LocalComputer;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'kozmo-local-')));
  root = path.join(base, 'computer');
  outside = path.join(base, 'outside');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
  computer = new LocalComputer({ id: 'c1', root, ownsRoot: true });
  await computer.start();
});
afterEach(async () => {
  await computer.destroy({ eraseHome: true });
  rmSync(base, { recursive: true, force: true });
});

/** Creates a symlink, or skips the test where the platform does not allow it (Windows without developer mode). */
function link(ctx: TestContext, target: string, at: string, type: 'file' | 'dir'): void {
  try {
    symlinkSync(target, at, type === 'dir' ? 'junction' : 'file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') ctx.skip();
    throw error;
  }
}

const outsideCode = { code: 'PATH_OUTSIDE_COMPUTER' };

describe('LocalComputer files', () => {
  it('writes, reads, lists, renames and removes inside its folder', async () => {
    await computer.files.write('/notes/today.md', 'hello');
    expect(readFileSync(path.join(root, 'notes', 'today.md'), 'utf8')).toBe('hello');
    const read = await computer.files.read('/notes/today.md', { maxBytes: 3 });
    expect(Buffer.from(read.data).toString()).toBe('hel');
    expect(read.truncated).toBe(true);
    expect(read.sizeBytes).toBe(5);

    await computer.files.mkdir('/a/b/c');
    const listing = await computer.files.list('/');
    expect(listing.map((e) => [e.name, e.type])).toEqual([
      ['a', 'directory'],
      ['notes', 'directory'],
    ]);
    const renamed = await computer.files.rename('/notes/today.md', 'tomorrow.md');
    expect(renamed).toBe('/notes/tomorrow.md');
    await computer.files.remove('/notes');
    expect(existsSync(path.join(root, 'notes'))).toBe(false);
  });

  it.each([
    '/../outside/secret.txt',
    '/a/../../outside/secret.txt',
    'relative.txt',
    '/a\\..\\..\\outside',
    '/nul\0byte',
  ])('rejects the escaping path %s', async (p) => {
    await expect(computer.files.read(p, { maxBytes: 10 })).rejects.toMatchObject(outsideCode);
    await expect(computer.files.write(p, 'x')).rejects.toMatchObject(outsideCode);
  });

  it('refuses to delete its own root', async () => {
    await expect(computer.files.remove('/')).rejects.toMatchObject(outsideCode);
  });

  it('does not follow a file symlink that points outside', async (ctx) => {
    link(ctx, path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'), 'file');
    await expect(computer.files.read('/leak.txt', { maxBytes: 100 })).rejects.toMatchObject(
      outsideCode,
    );
    await expect(computer.files.write('/leak.txt', 'overwritten')).rejects.toMatchObject(
      outsideCode,
    );
    expect(readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('top secret');
  });

  it('does not write through a directory symlink that points outside', async (ctx) => {
    link(ctx, outside, path.join(root, 'door'), 'dir');
    await expect(computer.files.write('/door/new.txt', 'x')).rejects.toMatchObject(outsideCode);
    await expect(computer.files.list('/door')).rejects.toMatchObject(outsideCode);
    await expect(computer.files.mkdir('/door/sub')).rejects.toMatchObject(outsideCode);
    expect(existsSync(path.join(outside, 'new.txt'))).toBe(false);
    expect(existsSync(path.join(outside, 'sub'))).toBe(false);
  });

  it('removes a symlink without touching its target', async (ctx) => {
    link(ctx, outside, path.join(root, 'door'), 'dir');
    await computer.files.remove('/door');
    expect(existsSync(path.join(outside, 'secret.txt'))).toBe(true);
  });

  it('allows symlinks that stay inside', async (ctx) => {
    await computer.files.write('/real.txt', 'inside');
    link(ctx, path.join(root, 'real.txt'), path.join(root, 'alias.txt'), 'file');
    const read = await computer.files.read('/alias.txt', { maxBytes: 100 });
    expect(Buffer.from(read.data).toString()).toBe('inside');
  });

  it('rejects a dangling symlink', async (ctx) => {
    link(ctx, path.join(outside, 'missing.txt'), path.join(root, 'dangling.txt'), 'file');
    await expect(computer.files.write('/dangling.txt', 'x')).rejects.toMatchObject(outsideCode);
    expect(existsSync(path.join(outside, 'missing.txt'))).toBe(false);
  });

  it('uploads and downloads', async () => {
    await computer.files.upload(path.join(outside, 'secret.txt'), '/inbox');
    expect(readFileSync(path.join(root, 'inbox', 'secret.txt'), 'utf8')).toBe('top secret');
    await expect(
      computer.files.upload(path.join(outside, 'secret.txt'), '/inbox'),
    ).rejects.toMatchObject({
      code: 'FILE_EXISTS',
    });
    const target = path.join(outside, 'copy.txt');
    await computer.files.download('/inbox/secret.txt', target);
    expect(readFileSync(target, 'utf8')).toBe('top secret');
  });
});

describe('LocalComputer paths', () => {
  it('maps agent paths to computer paths and back', () => {
    const agentPath = computer.toAgentPath('/src/index.ts');
    expect(agentPath).toBe(path.join(root, 'src', 'index.ts'));
    expect(computer.fromAgentPath(agentPath)).toBe('/src/index.ts');
    expect(computer.fromAgentPath(root)).toBe('/');
  });

  it('rejects agent paths outside the folder', () => {
    expect(() => computer.fromAgentPath(path.join(outside, 'secret.txt'))).toThrow(
      expect.objectContaining(outsideCode) as Error,
    );
    expect(() => computer.fromAgentPath(path.join(root, '..', 'outside'))).toThrow(
      expect.objectContaining(outsideCode) as Error,
    );
    expect(() => computer.fromAgentPath('relative/path')).toThrow(
      expect.objectContaining(outsideCode) as Error,
    );
  });

  it('splits computer paths', () => {
    expect(computerPathSegments('/')).toEqual([]);
    expect(computerPathSegments('/a/./b//c')).toEqual(['a', 'b', 'c']);
  });
});

describe('LocalComputer processes', () => {
  it('runs a command in its folder', async () => {
    const result = await computer.exec({
      command: process.execPath,
      args: ['-e', 'process.stdout.write(process.cwd())'],
    });
    expect(result.exitCode).toBe(0);
    expect(realpathSync(result.stdout)).toBe(realpathSync(root));
  });

  it('times out and kills a stuck command', async () => {
    const result = await computer.exec(
      { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] },
      { timeoutMs: 300 },
    );
    expect(result.timedOut).toBe(true);
  });

  it('stops every spawned process on stop()', async () => {
    const proc = await computer.spawn({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
    });
    expect(proc.running).toBe(true);
    await computer.stop();
    expect(proc.running).toBe(false);
    expect(computer.state()).toBe('stopped');
  });

  it('reports a missing program as a start failure', async () => {
    await expect(
      computer.spawn({ command: path.join(base, 'does-not-exist'), args: [] }),
    ).rejects.toMatchObject({ code: 'AGENT_START_FAILED' });
  });
});
