import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { KozmoError, describeError } from '../../shared/errors';
import { migrations as defaultMigrations, type Migration } from './migrations';

export type SqlValue = SQLInputValue;
export type Row = Record<string, SqlValue>;

/**
 * A thin wrapper over `node:sqlite` (built into the Node of Electron, so no native module).
 * Synchronous on purpose: queries are small and indexed, and a synchronous transaction cannot
 * interleave with another one on the main process's event loop.
 */
export class Database {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  #depth = 0;

  private constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /**
   * Opens (or creates) the database, switches to write-ahead logging and applies pending
   * migrations, each in its own transaction. Throws `MIGRATION_FAILED` when a migration fails
   * (the database stays at the last good version) and `DATABASE_TOO_NEW` when it was written by
   * a newer Kozmo.
   */
  static open(file: string, migrations: readonly Migration[] = defaultMigrations): Database {
    let raw: DatabaseSync;
    try {
      raw = new DatabaseSync(file);
    } catch (error) {
      throw new KozmoError('STORAGE', undefined, { detail: describeError(error), cause: error });
    }
    const db = new Database(raw);
    try {
      if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
      db.exec('PRAGMA foreign_keys = ON');
      db.exec('PRAGMA busy_timeout = 5000');
      applyMigrations(db, migrations);
    } catch (error) {
      db.close();
      throw error;
    }
    return db;
  }

  exec(sql: string): void {
    this.#db.exec(sql);
  }

  #prepare(sql: string): ReturnType<DatabaseSync['prepare']> {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  run(sql: string, ...params: SqlValue[]): { changes: number } {
    const result = this.#prepare(sql).run(...params);
    return { changes: Number(result.changes) };
  }

  get(sql: string, ...params: SqlValue[]): Row | undefined {
    return this.#prepare(sql).get(...params) as Row | undefined;
  }

  all(sql: string, ...params: SqlValue[]): Row[] {
    return this.#prepare(sql).all(...params) as Row[];
  }

  /** Runs `fn` in a transaction. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T {
    if (this.#depth > 0) {
      this.#depth++;
      try {
        return fn();
      } finally {
        this.#depth--;
      }
    }
    this.#db.exec('BEGIN IMMEDIATE');
    this.#depth = 1;
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    } finally {
      this.#depth = 0;
    }
  }

  userVersion(): number {
    const row = this.#db.prepare('PRAGMA user_version').get() as { user_version: number };
    return row.user_version;
  }

  close(): void {
    this.#statements.clear();
    if (this.#db.isOpen) this.#db.close();
  }
}

function applyMigrations(db: Database, migrations: readonly Migration[]): void {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  ordered.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new KozmoError('INTERNAL', undefined, {
        detail: `Migrations must be numbered 1..n without gaps; found ${migration.version}`,
      });
    }
  });
  const latest = ordered.length;
  const current = db.userVersion();
  if (current > latest) {
    throw new KozmoError('DATABASE_TOO_NEW', undefined, {
      detail: `Database version ${current}, app supports ${latest}`,
    });
  }
  for (const migration of ordered) {
    if (migration.version <= current) continue;
    try {
      db.transaction(() => {
        migration.up(db);
        // user_version lives in the database header, so it commits or rolls back with the rest.
        db.exec(`PRAGMA user_version = ${migration.version}`);
      });
    } catch (error) {
      throw new KozmoError('MIGRATION_FAILED', undefined, {
        detail: `Migration ${migration.version} (${migration.name}) failed: ${describeError(error)}`,
        cause: error,
      });
    }
  }
}
