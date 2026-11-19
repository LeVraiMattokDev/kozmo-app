import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KozmoError } from '../../../src/shared/errors';
import type { Item } from '../../../src/shared/model';
import { Database } from '../../../src/main/storage/database';
import { migrations, type Migration } from '../../../src/main/storage/migrations';
import { Store } from '../../../src/main/storage/store';
import { makeBot, makeComputer, makeConversation } from './fixtures';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'kozmo-storage-'));
  file = path.join(dir, 'kozmo.db');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function tableNames(db: Database): string[] {
  return db
    .all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((r) => (typeof r['name'] === 'string' ? r['name'] : ''));
}

describe('Database', () => {
  it('creates the schema and uses write-ahead logging', () => {
    const db = Database.open(file);
    expect(db.userVersion()).toBe(migrations.length);
    expect(tableNames(db)).toEqual(
      expect.arrayContaining([
        'bots',
        'computers',
        'conversations',
        'items',
        'turns',
        'approvals',
        'connections',
        'settings',
      ]),
    );
    expect(db.get('PRAGMA journal_mode')?.['journal_mode']).toBe('wal');
    db.close();
  });

  it('is idempotent when opened again', () => {
    Database.open(file).close();
    const db = Database.open(file);
    expect(db.userVersion()).toBe(migrations.length);
    db.close();
  });

  it('gives bots of an older database positions in the order they were created', () => {
    const old = Database.open(
      file,
      migrations.filter((m) => m.version < 3),
    );
    for (const [id, createdAt] of [
      ['late', 30],
      ['early', 10],
      ['middle', 20],
    ] as const) {
      old.run(
        `INSERT INTO computers (id, bot_id, kind, state, home_path, created_at)
          VALUES (?, ?, 'local', 'missing', '/', 1)`,
        `c-${id}`,
        id,
      );
      old.run(
        `INSERT INTO bots (id, name, avatar, role, instructions, provider_id, autonomy, computer_id,
          created_at, updated_at) VALUES (?, ?, ?, '', '', 'fake', 'ask', ?, ?, ?)`,
        id,
        id,
        JSON.stringify({ body: 'round', face: 'smile', palette: 'ocean', accessory: 'none' }),
        `c-${id}`,
        createdAt,
        createdAt,
      );
    }
    old.close();
    const db = Database.open(file);
    const bots = new Store(db).listBots(true);
    expect(bots.map((b) => [b.id, b.position])).toEqual([
      ['early', 0],
      ['middle', 1],
      ['late', 2],
    ]);
    db.close();
  });

  it('rolls back a failing migration and keeps the previous version intact', () => {
    const db = Database.open(file);
    const store = new Store(db);
    store.saveSettings({ ...store.getSettings(), theme: 'dark' });
    db.close();

    const broken: Migration = {
      version: migrations.length + 1,
      name: 'broken',
      up(d) {
        d.exec('CREATE TABLE half_done (id TEXT)');
        d.exec("UPDATE settings SET value = 'garbage'");
        throw new Error('disk on fire');
      },
    };
    let caught: unknown;
    try {
      Database.open(file, [...migrations, broken]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(KozmoError);
    expect((caught as KozmoError).code).toBe('MIGRATION_FAILED');

    const again = Database.open(file);
    expect(again.userVersion()).toBe(migrations.length);
    expect(tableNames(again)).not.toContain('half_done');
    expect(new Store(again).getSettings().theme).toBe('dark');
    again.close();
  });

  it('survives a process killed in the middle of a migration', () => {
    Database.open(file).close();
    // A separate process starts a migration-like transaction and dies before committing.
    const script = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec('BEGIN IMMEDIATE');
      db.exec('CREATE TABLE interrupted (id TEXT)');
      db.exec('PRAGMA user_version = 99');
      process.exit(3);
    `;
    const result = spawnSync(process.execPath, ['-e', script, file], { encoding: 'utf8' });
    expect(result.status).toBe(3);

    const db = Database.open(file);
    expect(db.userVersion()).toBe(migrations.length);
    expect(tableNames(db)).not.toContain('interrupted');
    db.close();
  });

  it('refuses a database written by a newer version', () => {
    const db = Database.open(file);
    db.exec(`PRAGMA user_version = ${migrations.length + 5}`);
    db.close();
    expect(() => Database.open(file)).toThrow(
      expect.objectContaining({ code: 'DATABASE_TOO_NEW' }) as Error,
    );
  });

  it('rejects migrations with gaps', () => {
    const gap: Migration = { version: migrations.length + 2, name: 'gap', up: () => undefined };
    expect(() => Database.open(file, [...migrations, gap])).toThrow(KozmoError);
  });

  it('rolls back a failed transaction', () => {
    const db = Database.open(file);
    expect(() =>
      db.transaction(() => {
        db.run("INSERT INTO settings (key, value) VALUES ('a', '1')");
        throw new Error('nope');
      }),
    ).toThrow('nope');
    expect(db.get("SELECT * FROM settings WHERE key = 'a'")).toBeUndefined();
    db.close();
  });
});

describe('Store', () => {
  it('round-trips bots, computers, conversations, turns, items and approvals', () => {
    const store = new Store(Database.open(file));
    const computer = makeComputer();
    const bot = makeBot({ computerId: computer.id });
    computer.botId = bot.id;
    store.insertComputer(computer);
    store.insertBot(bot);
    expect(store.getBot(bot.id)).toEqual(bot);
    expect(store.getComputer(computer.id)).toEqual(computer);

    const conversation = makeConversation(bot.id);
    store.insertConversation(conversation);
    expect(store.listConversations(bot.id, false)).toEqual([conversation]);

    store.saveTurn({
      id: 't1',
      conversationId: conversation.id,
      state: 'running',
      stopReason: null,
      usage: null,
      error: null,
      startedAt: 1,
      endedAt: null,
    });
    expect(store.listUnfinishedTurns().map((t) => t.id)).toEqual(['t1']);

    const items: Item[] = Array.from({ length: 30 }, (_, i) => ({
      id: `i${i}`,
      conversationId: conversation.id,
      turnId: 't1',
      seq: i,
      createdAt: i,
      type: 'bot-message',
      text: `message ${i}`,
    }));
    store.saveItems(items, 100);
    expect(store.nextSeq(conversation.id)).toBe(30);
    const latest = store.listItems(conversation.id, null, 10);
    expect(latest.items.map((i) => i.seq)).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
    expect(latest.hasMore).toBe(true);
    const oldest = store.listItems(conversation.id, 5, 10);
    expect(oldest.items.map((i) => i.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(oldest.hasMore).toBe(false);

    store.saveItems([{ ...items[0], type: 'bot-message', text: 'edited' } as Item], 200);
    expect(store.getItem('i0')).toMatchObject({ text: 'edited' });

    store.deleteConversation(conversation.id);
    expect(store.getItem('i0')).toBeNull();
    expect(store.getTurn('t1')).toBeNull();
    store.db.close();
  });

  it('keeps secrets out of connection records', () => {
    const store = new Store(Database.open(file));
    store.saveConnection({
      providerId: 'custom',
      state: 'connected',
      method: 'api-key',
      detail: null,
      error: null,
      checkedAt: 5,
      verified: true,
      verifiedAt: 7,
    });
    store.setSecret('custom', new Uint8Array([1, 2, 3]));
    expect(store.getConnection('custom')).not.toHaveProperty('secret');
    expect(store.getConnection('custom')).toMatchObject({ verified: true, verifiedAt: 7 });
    expect([...(store.getSecret('custom') ?? [])]).toEqual([1, 2, 3]);
    store.db.close();
  });
});
