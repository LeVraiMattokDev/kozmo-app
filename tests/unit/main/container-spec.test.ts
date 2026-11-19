import { describe, expect, it } from 'vitest';
import { needsOwnershipFix } from '../../../src/main/computers/container/computer';
import { containerSpec } from '../../../src/main/computers/container/spec';

describe('container computers', () => {
  it('hands shared files back on every rootful engine on Linux, Podman as root included', () => {
    const user = { uid: 1000 };
    const rootful = { rootless: false, virtualized: false };
    expect(needsOwnershipFix('linux', user, rootful)).toBe(true);
    expect(needsOwnershipFix('linux', user, { ...rootful, rootless: true })).toBe(false);
    expect(needsOwnershipFix('linux', user, { ...rootful, virtualized: true })).toBe(false);
    expect(needsOwnershipFix('linux', { uid: 0 }, rootful)).toBe(false);
    expect(needsOwnershipFix('darwin', user, rootful)).toBe(false);
  });

  it('covers hidden folders inside a shared folder, and nothing else', () => {
    const spec = containerSpec({
      image: 'img',
      hostname: 'computer',
      homeVolume: 'home',
      toolsVolume: 'tools',
      toolsReadOnly: true,
      authVolumes: [],
      sharedFolders: [
        { name: 'home', hostPath: '/home/ada', readOnly: false },
        { name: 'other', hostPath: '/srv/other', readOnly: true },
      ],
      hiddenHostPaths: ['/home/ada/.config/Kozmo', '/run/user/1000', '/home/adam'],
      limits: { memoryBytes: 1, pids: 1, cpus: null },
      labels: {},
      engine: { kind: 'docker' },
      hostPathForEngine: (p) => p,
      useTini: true,
    });
    const tmpfs = (spec['HostConfig'] as { Tmpfs: Record<string, string> }).Tmpfs;
    expect(Object.keys(tmpfs)).toEqual(['/run/kozmo', '/shared/home/.config/Kozmo']);
    expect(tmpfs['/shared/home/.config/Kozmo']).toBe('ro,size=65536,mode=0555');
  });
});
