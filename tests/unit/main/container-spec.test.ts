import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  needsOwnershipFix,
  type ContainerContext,
} from '../../../src/main/computers/container/computer';
import { EngineNames, LABEL, containerSpec } from '../../../src/main/computers/container/spec';
import type { EngineConnection } from '../../../src/main/computers/engine/service';
import { ComputerRegistry } from '../../../src/main/computers/registry';
import { Database } from '../../../src/main/storage/database';
import { Store } from '../../../src/main/storage/store';
import { EventLog, removeDir } from './harness';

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

describe('clean-up when the engine comes back', () => {
  it('removes leftovers of earlier runs, never the short-lived containers this run is using', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kozmo-reconcile-'));
    const store = new Store(Database.open(path.join(dir, 'k.db')));
    const names = new EngineNames('kozmo-test-', 'owner');
    const removed: string[] = [];
    const containers = [
      { Id: 'mine', Labels: { ...names.labels('signin'), [LABEL.instance]: 'this-run' } },
      { Id: 'old', Labels: { ...names.labels('signin'), [LABEL.instance]: 'earlier-run' } },
      { Id: 'older', Labels: names.labels('installer') },
    ];
    const client = {
      listContainers: () => Promise.resolve(containers),
      removeContainer: (id: string) => {
        removed.push(id);
        return Promise.resolve();
      },
      listVolumes: () => Promise.resolve([]),
    };
    const registry = new ComputerRegistry(store, new EventLog(), dir, {
      context: { names, instanceId: 'this-run' } as unknown as ContainerContext,
      config: () => {
        throw new Error('not used');
      },
    });
    await registry.reconcile({ client } as unknown as EngineConnection, () => undefined);
    expect(removed.sort()).toEqual(['old', 'older']);
    store.db.close();
    removeDir(dir);
  });
});
