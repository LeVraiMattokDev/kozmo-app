import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KEEP_SHARED_CREDENTIAL } from '../../../src/main/connections/service';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(): { home: string; shared: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'kozmo-keep-'));
  dirs.push(root);
  mkdirSync(path.join(root, 'auth'));
  return {
    home: path.join(root, 'home', '.codex', 'auth.json'),
    shared: path.join(root, 'auth', 'auth.json'),
  };
}

function keep(home: string, shared: string): number | null {
  return spawnSync('/bin/sh', ['-c', KEEP_SHARED_CREDENTIAL, 'kozmo-keep', home, shared]).status;
}

// The script runs in bots' computers, which are Linux; the same shell exists on macOS.
describe.skipIf(process.platform === 'win32')('keeping a credential an agent rewrote', () => {
  it('links the bot’s file to the shared one when there is nothing yet', () => {
    const { home, shared } = setup();
    expect(keep(home, shared)).toBe(0);
    expect(readlinkSync(home)).toBe(shared);
  });

  it('takes the file a sign-in wrote over the link, as Codex does, and links again', () => {
    const { home, shared } = setup();
    keep(home, shared);
    // Codex saves by writing a new file and renaming it over auth.json: the link is gone.
    writeFileSync(`${home}.tmp`, '{"tokens":"fresh"}');
    renameSync(`${home}.tmp`, home);
    expect(lstatSync(home).isSymbolicLink()).toBe(false);
    expect(keep(home, shared)).toBe(0);
    expect(readFileSync(shared, 'utf8')).toBe('{"tokens":"fresh"}');
    expect(readlinkSync(home)).toBe(shared);
    expect(readFileSync(home, 'utf8')).toBe('{"tokens":"fresh"}');
  });

  it('prefers the newer credential: a renewed one replaces the shared one, a stale one does not', () => {
    const { home, shared } = setup();
    keep(home, shared);
    writeFileSync(shared, 'shared');
    const old = new Date(Date.now() - 60_000);
    // A stale file of the bot's own: the shared one stays.
    rmSync(home);
    writeFileSync(home, 'stale');
    utimesSync(home, old, old);
    expect(keep(home, shared)).toBe(0);
    expect(readFileSync(shared, 'utf8')).toBe('shared');
    expect(readlinkSync(home)).toBe(shared);
    // A renewed one: it becomes the shared one.
    utimesSync(shared, old, old);
    rmSync(home);
    writeFileSync(home, 'renewed');
    expect(keep(home, shared)).toBe(0);
    expect(readFileSync(shared, 'utf8')).toBe('renewed');
  });

  it('never replaces the shared credential with an empty file', () => {
    const { home, shared } = setup();
    keep(home, shared);
    writeFileSync(shared, 'shared');
    rmSync(home);
    writeFileSync(home, '');
    expect(keep(home, shared)).toBe(0);
    expect(readFileSync(shared, 'utf8')).toBe('shared');
  });
});
