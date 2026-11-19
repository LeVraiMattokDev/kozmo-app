import { describe, expect, it } from 'vitest';
import { hostPathsToComputerPaths, pendingRootSuffix } from '../../../src/main/computers/paths';

const root = '/tmp/kozmo-e2e-x/computers/c1';

describe('hostPathsToComputerPaths', () => {
  it('turns paths under the folder into computer paths', () => {
    expect(hostPathsToComputerPaths(`Edit ${root}/src/app.ts`, [root])).toBe('Edit /src/app.ts');
    expect(hostPathsToComputerPaths(`cd ${root} && ls`, [root])).toBe('cd / && ls');
    expect(hostPathsToComputerPaths(`"${root}/a b.txt"`, [root])).toBe('"/a b.txt"');
    expect(hostPathsToComputerPaths(`${root}\n${root}/x\n`, [root])).toBe('/\n/x\n');
    expect(hostPathsToComputerPaths(`(${root}/x.ts:12)`, [root])).toBe('(/x.ts:12)');
  });

  it('leaves other paths and longer names alone', () => {
    expect(hostPathsToComputerPaths(`${root}-old/a`, [root])).toBe(`${root}-old/a`);
    expect(hostPathsToComputerPaths(`/data${root}/a`, [root])).toBe(`/data${root}/a`);
    expect(hostPathsToComputerPaths('/etc/hosts', [root])).toBe('/etc/hosts');
    expect(hostPathsToComputerPaths('anything', [])).toBe('anything');
    // A container's agent paths are computer paths already: "/" is never a root.
    expect(hostPathsToComputerPaths('/root/a', ['/'])).toBe('/root/a');
  });

  it('prefers the longest root, so a resolved folder and its link both work', () => {
    const roots = ['/var/f/c1', '/private/var/f/c1'];
    expect(hostPathsToComputerPaths('/private/var/f/c1/a and /var/f/c1/b', roots)).toBe(
      '/a and /b',
    );
  });

  it('converts Windows separators after a Windows folder', () => {
    const win = 'C:\\Users\\me\\Kozmo\\Ada';
    expect(hostPathsToComputerPaths(`Edit ${win}\\src\\app.ts now`, [win])).toBe(
      'Edit /src/app.ts now',
    );
  });

  it('judges a piece by the character before it', () => {
    expect(hostPathsToComputerPaths(`${root}/a`, [root], 'x')).toBe(`${root}/a`);
    expect(hostPathsToComputerPaths(`${root}/a`, [root], ' ')).toBe('/a');
  });
});

describe('pendingRootSuffix', () => {
  it('counts the end of the text that may still become a root', () => {
    expect(pendingRootSuffix('see /tmp/koz', [root])).toBe('/tmp/koz'.length);
    expect(pendingRootSuffix(`see ${root}`, [root])).toBe(root.length);
    expect(pendingRootSuffix('see /etc', [root])).toBe(0);
    expect(pendingRootSuffix('plain', [root])).toBe(0);
  });
});

describe('sentences', () => {
  it('reads a dot after a path as the end of a sentence', () => {
    expect(hostPathsToComputerPaths(`Saved in ${root}.`, [root])).toBe('Saved in /.');
    expect(hostPathsToComputerPaths(`Saved ${root}/a.ts. Done`, [root])).toBe('Saved /a.ts. Done');
    expect(hostPathsToComputerPaths(`${root}.old/a`, [root])).toBe(`${root}.old/a`);
  });

  it('holds back a whole root until the next character says how it reads', () => {
    expect(pendingRootSuffix(`in ${root}/`, [root])).toBe(root.length + 1);
    expect(pendingRootSuffix(`in ${root}.`, [root])).toBe(root.length + 1);
  });
});
