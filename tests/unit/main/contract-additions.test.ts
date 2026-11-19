import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeBot, createTestCore, removeDir, type TestCore } from './harness';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function testCore(platform: Parameters<typeof createTestCore>[0] = {}): TestCore {
  const t = createTestCore(platform);
  cleanups.push(() => removeDir(t.dataDir));
  cleanups.push(() => t.close());
  return t;
}

describe('computers.setSharedFolderReadOnly', () => {
  it('switches an already shared folder between read-only and read-write', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'kozmo-share-'));
    cleanups.push(() => removeDir(folder));
    const t = testCore({ platform: { pickFolder: () => Promise.resolve(folder) } });
    const { computerId } = await createFakeBot(t, {
      computer: { kind: 'container', image: null },
    });
    await t.call('computers.shareFolder', { computerId, name: 'project', readOnly: false });

    const locked = await t.call('computers.setSharedFolderReadOnly', {
      computerId,
      name: 'project',
      readOnly: true,
    });
    expect(locked.sharedFolders).toEqual([{ name: 'project', hostPath: folder, readOnly: true }]);
    const last = t.events.of('computer.changed').at(-1);
    expect(last?.computer.sharedFolders[0]?.readOnly).toBe(true);
    // Stored, not only announced.
    expect((await t.call('computers.get', { computerId })).sharedFolders[0]?.readOnly).toBe(true);

    const unlocked = await t.call('computers.setSharedFolderReadOnly', {
      computerId,
      name: 'project',
      readOnly: false,
    });
    expect(unlocked.sharedFolders[0]?.readOnly).toBe(false);
  });

  it('rejects a folder that is not shared', async () => {
    const t = testCore();
    const { computerId } = await createFakeBot(t, {
      computer: { kind: 'container', image: null },
    });
    await expect(
      t.call('computers.setSharedFolderReadOnly', { computerId, name: 'nope', readOnly: true }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
