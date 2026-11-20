import { z } from 'zod';
import { KozmoError, UserErrorSchema, type UserError } from '../../shared/errors';
import {
  ApprovalSchema,
  AvatarSchema,
  CommandSchema,
  ConnectionSchema,
  FirstRunStateSchema,
  SettingsSchema,
  SharedFolderSchema,
  ConversationOriginSchema,
  RoutineScheduleSchema,
  RoutineSchema,
  type Routine,
  UsageSchema,
  type Usage,
  defaultSettings,
  type Approval,
  type Bot,
  type Computer,
  type Connection,
  type Conversation,
  type FirstRunState,
  type Item,
  type Settings,
  type Turn,
} from '../../shared/model';
import type { Database, Row, SqlValue } from './database';

// --- Row helpers ------------------------------------------------------------------------------

function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') throw corrupt(column);
  return value;
}
function textOrNull(row: Row, column: string): string | null {
  const value = row[column];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw corrupt(column);
  return value;
}
function int(row: Row, column: string): number {
  const value = row[column];
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  throw corrupt(column);
}
function intOrNull(row: Row, column: string): number | null {
  const value = row[column];
  if (value === null || value === undefined) return null;
  return int(row, column);
}
function json<T>(row: Row, column: string, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(JSON.parse(text(row, column)));
  if (!parsed.success) throw corrupt(column);
  return parsed.data;
}
function jsonOrNull<T>(row: Row, column: string, schema: z.ZodType<T>): T | null {
  return row[column] === null || row[column] === undefined ? null : json(row, column, schema);
}
function corrupt(column: string): KozmoError {
  return new KozmoError('STORAGE', undefined, { detail: `Unexpected value in column ${column}` });
}
function toJson(value: unknown): string {
  return JSON.stringify(value);
}
function nullableJson(value: unknown): string | null {
  return value === null ? null : JSON.stringify(value);
}

const errorOrNull = (value: UserError | null): string | null => nullableJson(value);

/** Rows of a local computer that Kozmo created itself (so it may erase the folder). */
export interface StoredComputer extends Computer {
  localPathOwned: boolean;
}

/**
 * Typed access to every table. All writes go through here, so the shape of the database is
 * known in one place. Methods are synchronous; callers group them with `transaction`.
 */
export class Store {
  constructor(readonly db: Database) {}

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn);
  }

  // --- Settings and first run -----------------------------------------------------------------

  #getSetting<T>(key: string, schema: z.ZodType<T>): T | null {
    const row = this.db.get('SELECT value FROM settings WHERE key = ?', key);
    if (!row) return null;
    const parsed = schema.safeParse(JSON.parse(text(row, 'value')));
    return parsed.success ? parsed.data : null;
  }

  #setSetting(key: string, value: unknown): void {
    this.db.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      toJson(value),
    );
  }

  getSettings(): Settings {
    const stored = this.#getSetting('settings', SettingsSchema.partial());
    return SettingsSchema.parse({ ...defaultSettings, ...stored });
  }

  saveSettings(settings: Settings): void {
    this.#setSetting('settings', settings);
  }

  getFirstRun(): FirstRunState {
    return (
      this.#getSetting('firstRun', FirstRunStateSchema) ?? {
        completed: false,
        steps: { engine: 'pending', connection: 'pending', bot: 'pending' },
      }
    );
  }

  saveFirstRun(state: FirstRunState): void {
    this.#setSetting('firstRun', state);
  }

  /**
   * A random id of this installation, created on first use. It labels the engine objects Kozmo
   * creates, so two installations sharing an engine never touch each other's.
   */
  installationId(create: () => string): string {
    const existing = this.#getSetting('installationId', z.string().regex(/^[a-z0-9-]{8,64}$/));
    if (existing) return existing;
    const id = create();
    this.#setSetting('installationId', id);
    return id;
  }

  getWindowBounds<T>(schema: z.ZodType<T>): T | null {
    return this.#getSetting('windowBounds', schema);
  }

  saveWindowBounds(bounds: unknown): void {
    this.#setSetting('windowBounds', bounds);
  }

  // --- Computers -------------------------------------------------------------------------------

  #computer(row: Row): StoredComputer {
    return {
      id: text(row, 'id'),
      botId: text(row, 'bot_id'),
      kind: z.enum(['container', 'local']).parse(text(row, 'kind')),
      state: z
        .enum(['missing', 'creating', 'stopped', 'starting', 'running', 'error'])
        .parse(text(row, 'state')),
      image: textOrNull(row, 'image'),
      localPath: textOrNull(row, 'local_path'),
      localPathOwned: int(row, 'local_path_owned') === 1,
      homePath: text(row, 'home_path'),
      sharedFolders: json(row, 'shared_folders', z.array(SharedFolderSchema)),
      error: jsonOrNull(row, 'error', UserErrorSchema),
      createdAt: int(row, 'created_at'),
    };
  }

  insertComputer(computer: StoredComputer): void {
    this.db.run(
      `INSERT INTO computers (id, bot_id, kind, state, image, local_path, local_path_owned, home_path,
        shared_folders, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      computer.id,
      computer.botId,
      computer.kind,
      computer.state,
      computer.image,
      computer.localPath,
      computer.localPathOwned ? 1 : 0,
      computer.homePath,
      toJson(computer.sharedFolders),
      errorOrNull(computer.error),
      computer.createdAt,
    );
  }

  updateComputer(computer: StoredComputer): void {
    this.db.run(
      `UPDATE computers SET state = ?, image = ?, local_path = ?, local_path_owned = ?, home_path = ?,
        shared_folders = ?, error = ? WHERE id = ?`,
      computer.state,
      computer.image,
      computer.localPath,
      computer.localPathOwned ? 1 : 0,
      computer.homePath,
      toJson(computer.sharedFolders),
      errorOrNull(computer.error),
      computer.id,
    );
  }

  getComputer(id: string): StoredComputer | null {
    const row = this.db.get('SELECT * FROM computers WHERE id = ?', id);
    return row ? this.#computer(row) : null;
  }

  listComputers(): StoredComputer[] {
    return this.db.all('SELECT * FROM computers ORDER BY created_at').map((r) => this.#computer(r));
  }

  deleteComputer(id: string): void {
    this.db.run('DELETE FROM computers WHERE id = ?', id);
  }

  // --- Bots ------------------------------------------------------------------------------------

  #bot(row: Row): Bot {
    return {
      id: text(row, 'id'),
      name: text(row, 'name'),
      avatar: json(row, 'avatar', AvatarSchema),
      role: text(row, 'role'),
      instructions: text(row, 'instructions'),
      providerId: text(row, 'provider_id'),
      model: textOrNull(row, 'model'),
      autonomy: z.enum(['ask', 'auto-edit', 'full']).parse(text(row, 'autonomy')),
      computerId: text(row, 'computer_id'),
      agentCommand: jsonOrNull(row, 'agent_command', CommandSchema),
      createdAt: int(row, 'created_at'),
      updatedAt: int(row, 'updated_at'),
      archivedAt: intOrNull(row, 'archived_at'),
      position: int(row, 'position'),
    };
  }

  insertBot(bot: Bot): void {
    this.db.run(
      `INSERT INTO bots (id, name, avatar, role, instructions, provider_id, model, autonomy, computer_id,
        agent_command, created_at, updated_at, archived_at, position)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      bot.id,
      bot.name,
      toJson(bot.avatar),
      bot.role,
      bot.instructions,
      bot.providerId,
      bot.model,
      bot.autonomy,
      bot.computerId,
      nullableJson(bot.agentCommand),
      bot.createdAt,
      bot.updatedAt,
      bot.archivedAt,
      bot.position,
    );
  }

  /** The position after every bot's, for a new bot. */
  nextBotPosition(): number {
    const row = this.db.get('SELECT COALESCE(MAX(position) + 1, 0) AS next FROM bots');
    return row ? int(row, 'next') : 0;
  }

  /** Stores positions; `positions` maps bot ids to their new position. */
  setBotPositions(positions: ReadonlyMap<string, number>): void {
    for (const [id, position] of positions)
      this.db.run('UPDATE bots SET position = ? WHERE id = ?', position, id);
  }

  updateBot(bot: Bot): void {
    this.db.run(
      `UPDATE bots SET name = ?, avatar = ?, role = ?, instructions = ?, provider_id = ?, model = ?,
        autonomy = ?, agent_command = ?, updated_at = ?, archived_at = ? WHERE id = ?`,
      bot.name,
      toJson(bot.avatar),
      bot.role,
      bot.instructions,
      bot.providerId,
      bot.model,
      bot.autonomy,
      nullableJson(bot.agentCommand),
      bot.updatedAt,
      bot.archivedAt,
      bot.id,
    );
  }

  getBot(id: string): Bot | null {
    const row = this.db.get('SELECT * FROM bots WHERE id = ?', id);
    return row ? this.#bot(row) : null;
  }

  listBots(includeArchived: boolean): Bot[] {
    const sql = includeArchived
      ? 'SELECT * FROM bots ORDER BY position, created_at'
      : 'SELECT * FROM bots WHERE archived_at IS NULL ORDER BY position, created_at';
    return this.db.all(sql).map((r) => this.#bot(r));
  }

  deleteBot(id: string): void {
    this.db.run('DELETE FROM bots WHERE id = ?', id);
  }

  // --- Conversations ---------------------------------------------------------------------------

  #conversation(row: Row): Conversation {
    return {
      id: text(row, 'id'),
      botId: text(row, 'bot_id'),
      origin: jsonOrNull(row, 'origin', ConversationOriginSchema),
      title: text(row, 'title'),
      titleIsCustom: int(row, 'title_is_custom') === 1,
      agentSessionId: textOrNull(row, 'agent_session_id'),
      createdAt: int(row, 'created_at'),
      updatedAt: int(row, 'updated_at'),
      archivedAt: intOrNull(row, 'archived_at'),
    };
  }

  insertConversation(c: Conversation): void {
    this.db.run(
      `INSERT INTO conversations (id, bot_id, origin, title, title_is_custom, agent_session_id,
        created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      c.id,
      c.botId,
      nullableJson(c.origin),
      c.title,
      c.titleIsCustom ? 1 : 0,
      c.agentSessionId,
      c.createdAt,
      c.updatedAt,
      c.archivedAt,
    );
  }

  updateConversation(c: Conversation): void {
    this.db.run(
      `UPDATE conversations SET title = ?, title_is_custom = ?, agent_session_id = ?, updated_at = ?,
        archived_at = ? WHERE id = ?`,
      c.title,
      c.titleIsCustom ? 1 : 0,
      c.agentSessionId,
      c.updatedAt,
      c.archivedAt,
      c.id,
    );
  }

  getConversation(id: string): Conversation | null {
    const row = this.db.get('SELECT * FROM conversations WHERE id = ?', id);
    return row ? this.#conversation(row) : null;
  }

  listConversations(botId: string, includeArchived: boolean): Conversation[] {
    const sql = includeArchived
      ? 'SELECT * FROM conversations WHERE bot_id = ? ORDER BY updated_at DESC'
      : 'SELECT * FROM conversations WHERE bot_id = ? AND archived_at IS NULL ORDER BY updated_at DESC';
    return this.db.all(sql, botId).map((r) => this.#conversation(r));
  }

  deleteConversation(id: string): void {
    this.db.run('DELETE FROM conversations WHERE id = ?', id);
  }

  /** The conversation in which `fromBotId` writes to `botId`, if they already have one. */
  findPeerConversation(botId: string, fromBotId: string): Conversation | null {
    const row = this.db
      .all('SELECT * FROM conversations WHERE bot_id = ? AND origin IS NOT NULL', botId)
      .map((r) => this.#conversation(r))
      .find((c) => c.origin?.kind === 'bot' && c.origin.botId === fromBotId && !c.archivedAt);
    return row ?? null;
  }

  // --- Routines --------------------------------------------------------------------------------

  #routine(row: Row): Routine {
    return RoutineSchema.parse({
      id: text(row, 'id'),
      botId: text(row, 'bot_id'),
      name: text(row, 'name'),
      prompt: text(row, 'prompt'),
      schedule: json(row, 'schedule', RoutineScheduleSchema),
      enabled: int(row, 'enabled') === 1,
      conversationId: textOrNull(row, 'conversation_id'),
      createdByBotId: textOrNull(row, 'created_by_bot_id'),
      createdAt: int(row, 'created_at'),
      lastRunAt: intOrNull(row, 'last_run_at'),
      lastStatus: textOrNull(row, 'last_status'),
      nextRunAt: intOrNull(row, 'next_run_at'),
    });
  }

  saveRoutine(r: Routine): void {
    this.db.run(
      `INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, conversation_id,
        created_by_bot_id, created_at, last_run_at, last_status, next_run_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, prompt = excluded.prompt,
        schedule = excluded.schedule, enabled = excluded.enabled,
        conversation_id = excluded.conversation_id, last_run_at = excluded.last_run_at,
        last_status = excluded.last_status, next_run_at = excluded.next_run_at`,
      r.id,
      r.botId,
      r.name,
      r.prompt,
      toJson(r.schedule),
      r.enabled ? 1 : 0,
      r.conversationId,
      r.createdByBotId,
      r.createdAt,
      r.lastRunAt,
      r.lastStatus,
      r.nextRunAt,
    );
  }

  getRoutine(id: string): Routine | null {
    const row = this.db.get('SELECT * FROM routines WHERE id = ?', id);
    return row ? this.#routine(row) : null;
  }

  /** Routines of one bot, or of every bot, oldest first. */
  listRoutines(botId: string | null): Routine[] {
    const rows =
      botId === null
        ? this.db.all('SELECT * FROM routines ORDER BY created_at, id')
        : this.db.all('SELECT * FROM routines WHERE bot_id = ? ORDER BY created_at, id', botId);
    return rows.map((r) => this.#routine(r));
  }

  deleteRoutine(id: string): void {
    this.db.run('DELETE FROM routines WHERE id = ?', id);
  }

  // --- Turns -----------------------------------------------------------------------------------

  #turn(row: Row): Turn {
    return {
      id: text(row, 'id'),
      conversationId: text(row, 'conversation_id'),
      state: z
        .enum(['queued', 'running', 'waiting-approval', 'completed', 'cancelled', 'failed'])
        .parse(text(row, 'state')),
      stopReason: z
        .enum(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled', 'error'])
        .nullable()
        .parse(textOrNull(row, 'stop_reason')),
      usage: jsonOrNull(row, 'usage', UsageSchema),
      error: jsonOrNull(row, 'error', UserErrorSchema),
      startedAt: int(row, 'started_at'),
      endedAt: intOrNull(row, 'ended_at'),
    };
  }

  saveTurn(turn: Turn): void {
    this.db.run(
      `INSERT INTO turns (id, conversation_id, state, stop_reason, usage, error, started_at, ended_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET state = excluded.state, stop_reason = excluded.stop_reason,
          usage = excluded.usage, error = excluded.error, ended_at = excluded.ended_at`,
      turn.id,
      turn.conversationId,
      turn.state,
      turn.stopReason,
      nullableJson(turn.usage),
      errorOrNull(turn.error),
      turn.startedAt,
      turn.endedAt,
    );
  }

  getTurn(id: string): Turn | null {
    const row = this.db.get('SELECT * FROM turns WHERE id = ?', id);
    return row ? this.#turn(row) : null;
  }

  listTurns(conversationId: string): Turn[] {
    return this.db
      .all(
        'SELECT * FROM turns WHERE conversation_id = ? ORDER BY started_at, rowid',
        conversationId,
      )
      .map((r) => this.#turn(r));
  }

  /** Turns that were not finished, for recovery after a crash. */
  /** Every turn since `since` (`null`: all of them) with its bot, for the usage summary. */
  listUsage(since: number | null): { botId: string; startedAt: number; usage: Usage | null }[] {
    const rows = this.db.all(
      `SELECT c.bot_id AS bot_id, t.started_at AS started_at, t.usage AS usage
         FROM turns t JOIN conversations c ON c.id = t.conversation_id
        WHERE t.started_at >= ? ORDER BY t.started_at`,
      since ?? 0,
    );
    return rows.map((row) => ({
      botId: String(row['bot_id']),
      startedAt: Number(row['started_at']),
      usage: jsonOrNull(row, 'usage', UsageSchema),
    }));
  }

  listUnfinishedTurns(): Turn[] {
    return this.db
      .all(
        "SELECT * FROM turns WHERE state IN ('queued', 'running', 'waiting-approval') ORDER BY started_at",
      )
      .map((r) => this.#turn(r));
  }

  // --- Items -----------------------------------------------------------------------------------

  /** Inserts or replaces items, in one transaction. */
  saveItems(items: readonly Item[], now: number): void {
    if (items.length === 0) return;
    this.transaction(() => {
      for (const item of items) {
        this.db.run(
          `INSERT INTO items (id, conversation_id, seq, turn_id, type, data, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
          item.id,
          item.conversationId,
          item.seq,
          item.turnId,
          item.type,
          toJson(item),
          item.createdAt,
          now,
        );
      }
    });
  }

  /**
   * Items are stored as validated JSON written by this module, so they are read back without a
   * full schema parse: transcripts are large and this is on the path of switching conversation.
   */
  #item(row: Row): Item {
    return JSON.parse(text(row, 'data')) as Item;
  }

  getItem(id: string): Item | null {
    const row = this.db.get('SELECT data FROM items WHERE id = ?', id);
    return row ? this.#item(row) : null;
  }

  listItems(
    conversationId: string,
    beforeSeq: number | null,
    limit: number,
  ): { items: Item[]; hasMore: boolean } {
    const params: SqlValue[] = [conversationId];
    let sql = 'SELECT data FROM items WHERE conversation_id = ?';
    if (beforeSeq !== null) {
      sql += ' AND seq < ?';
      params.push(beforeSeq);
    }
    sql += ' ORDER BY seq DESC LIMIT ?';
    params.push(limit + 1);
    const rows = this.db.all(sql, ...params);
    const hasMore = rows.length > limit;
    const items = rows
      .slice(0, limit)
      .map((r) => this.#item(r))
      .reverse();
    return { items, hasMore };
  }

  /** Items of one turn, in order. */
  listTurnItems(turnId: string): Item[] {
    return this.db
      .all('SELECT data FROM items WHERE turn_id = ? ORDER BY seq', turnId)
      .map((r) => this.#item(r));
  }

  nextSeq(conversationId: string): number {
    const row = this.db.get(
      'SELECT MAX(seq) AS max_seq FROM items WHERE conversation_id = ?',
      conversationId,
    );
    const max = row ? intOrNull(row, 'max_seq') : null;
    return max === null ? 0 : max + 1;
  }

  // --- Approvals -------------------------------------------------------------------------------

  saveApproval(approval: Approval): void {
    this.db.run(
      `INSERT INTO approvals (id, conversation_id, state, data, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET state = excluded.state, data = excluded.data`,
      approval.id,
      approval.conversationId,
      approval.state,
      toJson(approval),
      approval.createdAt,
    );
  }

  getApproval(id: string): Approval | null {
    const row = this.db.get('SELECT data FROM approvals WHERE id = ?', id);
    return row ? json(row, 'data', ApprovalSchema) : null;
  }

  listPendingApprovals(): Approval[] {
    return this.db
      .all("SELECT data FROM approvals WHERE state = 'pending' ORDER BY created_at")
      .map((r) => json(r, 'data', ApprovalSchema));
  }

  // --- Connections -----------------------------------------------------------------------------

  getConnection(providerId: string): Connection | null {
    const row = this.db.get('SELECT * FROM connections WHERE provider_id = ?', providerId);
    if (!row) return null;
    return ConnectionSchema.parse({
      providerId: text(row, 'provider_id'),
      state: text(row, 'state'),
      method: textOrNull(row, 'method'),
      detail: textOrNull(row, 'detail'),
      error: jsonOrNull(row, 'error', UserErrorSchema),
      checkedAt: intOrNull(row, 'checked_at'),
      verified: intOrNull(row, 'verified_at') !== null,
      verifiedAt: intOrNull(row, 'verified_at'),
    });
  }

  saveConnection(connection: Connection): void {
    this.db.run(
      `INSERT INTO connections (provider_id, state, method, detail, error, checked_at, verified_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider_id) DO UPDATE SET state = excluded.state, method = excluded.method,
          detail = excluded.detail, error = excluded.error, checked_at = excluded.checked_at,
          verified_at = excluded.verified_at`,
      connection.providerId,
      connection.state,
      connection.method,
      connection.detail,
      errorOrNull(connection.error),
      connection.checkedAt,
      connection.verified ? (connection.verifiedAt ?? connection.checkedAt ?? 0) : null,
    );
  }

  /** The encrypted secret of a connection. Never leaves the main process. */
  getSecret(providerId: string): Uint8Array | null {
    const row = this.db.get('SELECT secret FROM connections WHERE provider_id = ?', providerId);
    const value = row?.['secret'];
    return value instanceof Uint8Array ? value : null;
  }

  setSecret(providerId: string, secret: Uint8Array | null): void {
    this.db.run('UPDATE connections SET secret = ? WHERE provider_id = ?', secret, providerId);
  }
}
