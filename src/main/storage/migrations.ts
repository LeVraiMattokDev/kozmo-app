import type { Database } from './database';

/**
 * A schema change. Versions are 1..n without gaps, applied in order, each in a transaction
 * together with the `user_version` bump. Never edit a released migration: add a new one.
 */
export interface Migration {
  version: number;
  name: string;
  up(db: Database): void;
}

export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    up(db) {
      db.exec(`
        CREATE TABLE settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        ) STRICT;

        CREATE TABLE computers (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('container', 'local')),
          state TEXT NOT NULL,
          image TEXT,
          local_path TEXT,
          local_path_owned INTEGER NOT NULL DEFAULT 0,
          home_path TEXT NOT NULL,
          shared_folders TEXT NOT NULL DEFAULT '[]',
          error TEXT,
          created_at INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE bots (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          avatar TEXT NOT NULL,
          role TEXT NOT NULL,
          instructions TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          model TEXT,
          autonomy TEXT NOT NULL CHECK (autonomy IN ('ask', 'auto-edit', 'full')),
          computer_id TEXT NOT NULL REFERENCES computers(id),
          agent_command TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          archived_at INTEGER
        ) STRICT;

        CREATE TABLE conversations (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          title_is_custom INTEGER NOT NULL DEFAULT 0,
          agent_session_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          archived_at INTEGER
        ) STRICT;
        CREATE INDEX conversations_by_bot ON conversations (bot_id, updated_at DESC);

        CREATE TABLE turns (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          state TEXT NOT NULL,
          stop_reason TEXT,
          usage TEXT,
          error TEXT,
          started_at INTEGER NOT NULL,
          ended_at INTEGER
        ) STRICT;
        CREATE INDEX turns_by_conversation ON turns (conversation_id, started_at);
        CREATE INDEX turns_by_state ON turns (state);

        CREATE TABLE items (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          turn_id TEXT NOT NULL,
          type TEXT NOT NULL,
          data TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (conversation_id, seq)
        ) STRICT;

        CREATE TABLE approvals (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          state TEXT NOT NULL,
          data TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX approvals_by_state ON approvals (state, created_at);

        CREATE TABLE connections (
          provider_id TEXT PRIMARY KEY,
          state TEXT NOT NULL,
          method TEXT,
          detail TEXT,
          error TEXT,
          checked_at INTEGER,
          secret BLOB
        ) STRICT;
      `);
    },
  },
  {
    version: 2,
    name: 'verified connections',
    up(db) {
      // When a bot's request first succeeded with the connection's credential.
      db.exec('ALTER TABLE connections ADD COLUMN verified_at INTEGER');
    },
  },
  {
    version: 3,
    name: 'bot order',
    up(db) {
      // The person's order of bots; existing bots keep the order they were created in.
      db.exec(`
        ALTER TABLE bots ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
        UPDATE bots SET position = (
          SELECT COUNT(*) FROM bots AS earlier
          WHERE earlier.created_at < bots.created_at
            OR (earlier.created_at = bots.created_at AND earlier.id < bots.id)
        );
      `);
    },
  },
  {
    version: 4,
    name: 'routines and conversations between bots',
    up(db) {
      db.exec(`
        -- Who a conversation is with when it is not the person: {"kind":"bot"|"routine",...}.
        ALTER TABLE conversations ADD COLUMN origin TEXT;

        CREATE TABLE routines (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          schedule TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          conversation_id TEXT,
          created_by_bot_id TEXT,
          created_at INTEGER NOT NULL,
          last_run_at INTEGER,
          last_status TEXT,
          next_run_at INTEGER
        ) STRICT;
        CREATE INDEX routines_by_bot ON routines (bot_id, created_at);
      `);
    },
  },
];
