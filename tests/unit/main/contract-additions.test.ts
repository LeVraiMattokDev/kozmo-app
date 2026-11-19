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

describe('bots.reorder', () => {
  it('stores the order, lists bots in it, and places new bots last', async () => {
    const t = testCore();
    const a = await createFakeBot(t, { name: 'Ada' });
    const b = await createFakeBot(t, { name: 'Bo' });
    const c = await createFakeBot(t, { name: 'Cy' });
    const names = async (): Promise<string[]> =>
      (await t.call('bots.list', { includeArchived: false })).map((bot) => bot.name);
    expect(await names()).toEqual(['Ada', 'Bo', 'Cy']);

    const before = t.events.of('bot.changed').length;
    const ordered = await t.call('bots.reorder', { botIds: [c.botId, a.botId, b.botId] });
    expect(ordered.map((bot) => bot.name)).toEqual(['Cy', 'Ada', 'Bo']);
    expect(await names()).toEqual(['Cy', 'Ada', 'Bo']);
    // Every bot moved, so each is announced with its new position.
    const changed = t.events.of('bot.changed').slice(before);
    expect(changed.map((e) => [e.bot.name, e.bot.position])).toEqual([
      ['Ada', 1],
      ['Bo', 2],
      ['Cy', 0],
    ]);

    await createFakeBot(t, { name: 'Di' });
    expect(await names()).toEqual(['Cy', 'Ada', 'Bo', 'Di']);

    // An archived bot keeps its place for when it comes back.
    await t.call('bots.archive', { botId: a.botId });
    await t.call('bots.reorder', { botIds: [b.botId, c.botId] });
    await t.call('bots.restore', { botId: a.botId });
    expect(await names()).toEqual(['Bo', 'Cy', 'Ada', 'Di']);
  });

  it('rejects unknown and repeated bots', async () => {
    const t = testCore();
    const a = await createFakeBot(t);
    await expect(t.call('bots.reorder', { botIds: [a.botId, 'missing'] })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(t.call('bots.reorder', { botIds: [a.botId, a.botId] })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });
});
