import type * as acp from '@agentclientprotocol/sdk';
import type {
  ApprovalOption,
  ApprovalRequestItem,
  ApprovalState,
  Diff,
  Item,
  NoticeItem,
  PlanEntry,
  PlanItem,
  ToolCallItem,
  ToolKind,
  ToolStatus,
  MessageAuthor,
  Usage,
  UserMessageItem,
} from '../../shared/model';
import { hostPathsToComputerPaths, pendingRootSuffix } from '../computers/paths';
import type { ItemBatcher } from './batcher';

/** Largest stored size of one text field of a tool call (output, terminal output, diff side). */
export const MAX_TOOL_FIELD_CHARS = 64 * 1024;
/**
 * Longest text Kozmo keeps in one message or thought. Every streamed change rewrites the item in
 * the database and a whole item crosses IPC when a conversation opens, so a reply beyond this is
 * cut, with a mark that says so.
 */
export const MAX_MESSAGE_CHARS = 1_000_000;
const CUT_MARK = '\n\n…';

/** Most plan entries, diffs and locations kept for one item, and the longest plan entry. */
export const MAX_LIST_ENTRIES = 200;
export const MAX_PLAN_ENTRY_CHARS = 2000;
/** All diffs of one tool call together. */
const MAX_DIFF_CHARS_TOTAL = 256 * 1024;

/** Longest title Kozmo keeps (the schema's limit for tool calls and approvals). */
export const MAX_TITLE_CHARS = 2000;

/** A count the agent reported, as a safe non-negative integer (storage rejects anything else). */
function safeCount(value: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(value)));
}

/** The model an agent says its usage belongs to (`_claude/model`, or a plain `model` key). */
function reportedModel(meta: unknown): string | null {
  if (typeof meta !== 'object' || meta === null) return null;
  const record = meta as Record<string, unknown>;
  const value = record['_claude/model'] ?? record['model'];
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 200) : null;
}

export interface TranscriptDeps {
  conversationId: string;
  /** The next free `seq` in the conversation. */
  nextSeq: number;
  batcher: ItemBatcher;
  newId: () => string;
  now: () => number;
}

/** What an update means beyond the transcript. */
export interface UpdateEffects {
  usage?: Usage;
  title?: string;
}

function clipHead(text: string): { text: string; clipped: boolean } {
  if (text.length <= MAX_TOOL_FIELD_CHARS) return { text, clipped: false };
  return { text: `${text.slice(0, MAX_TOOL_FIELD_CHARS)}\n…`, clipped: true };
}

function clipTail(text: string): { text: string; clipped: boolean } {
  if (text.length <= MAX_TOOL_FIELD_CHARS) return { text, clipped: false };
  return { text: `…\n${text.slice(text.length - MAX_TOOL_FIELD_CHARS)}`, clipped: true };
}

/** Renders one ACP content block as Markdown-safe text. */
export function contentBlockToText(block: acp.ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'image':
      return '[image]';
    case 'audio':
      return '[audio]';
    case 'resource_link':
      return `[${block.title ?? block.name}](${block.uri})`;
    case 'resource':
      return 'text' in block.resource ? block.resource.text : `[${block.resource.uri}]`;
  }
}

export function mapToolKind(kind: acp.ToolKind | null | undefined): ToolKind {
  if (!kind) return 'other';
  return kind === 'switch_mode' ? 'switch-mode' : kind;
}

export function mapToolStatus(status: acp.ToolCallStatus | null | undefined): ToolStatus {
  switch (status) {
    case 'in_progress':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    default:
      return 'pending';
  }
}

export function mapPermissionKind(kind: acp.PermissionOptionKind): ApprovalOption['kind'] {
  switch (kind) {
    case 'allow_once':
      return 'allow-once';
    case 'allow_always':
      return 'allow-always';
    case 'reject_once':
      return 'deny-once';
    case 'reject_always':
      return 'deny-always';
  }
}

/** A one-line summary of a tool's input: the command, the path, or compact JSON. */
export function summarizeInput(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') return raw.slice(0, 1000);
  if (typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    const command = record['command'] ?? record['cmd'];
    if (typeof command === 'string') return command.slice(0, 1000);
    if (Array.isArray(command)) return command.map(String).join(' ').slice(0, 1000);
    for (const key of ['path', 'file_path', 'filePath', 'url', 'query', 'pattern']) {
      const value = record[key];
      if (typeof value === 'string') return value.slice(0, 1000);
    }
  }
  try {
    return JSON.stringify(raw).slice(0, 1000);
  } catch {
    return null;
  }
}

function rawOutputText(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') return raw;
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return null;
  }
}

/**
 * Builds a conversation's transcript from what happens in a turn: the person's message, ACP
 * session updates, approvals and notices. Holds the current turn's items in memory so updates
 * can be applied, and sends every change through the batcher (which persists and delivers).
 */
export class Transcript {
  readonly #deps: TranscriptDeps;
  #nextSeq: number;
  #turnId: string | null = null;
  /** The id of the most recently created item, to know when a text run is interrupted. */
  #lastItemId: string | null = null;
  #text: {
    item: Extract<Item, { type: 'bot-message' | 'thought' }>;
    messageId: string | null;
  } | null = null;
  readonly #tools = new Map<string, ToolCallItem>();
  readonly #terminals = new Map<string, Set<string>>();
  #plan: PlanItem | null = null;
  #compaction: NoticeItem | null = null;
  /**
   * Host folders that agent paths start with on a local computer (empty in a container, where
   * agent paths are already computer paths). Paths under them are shown as computer paths.
   */
  #roots: readonly string[] = [];
  /** Streamed text held back because it may be the start of a host path. */
  #held = '';

  constructor(deps: TranscriptDeps) {
    this.#deps = deps;
    this.#nextSeq = deps.nextSeq;
  }

  get conversationId(): string {
    return this.#deps.conversationId;
  }

  /** Sets the host folders whose paths are rewritten as computer paths (see `#roots`). */
  setPathRoots(roots: readonly string[]): void {
    this.#releaseHeld();
    this.#roots = roots.filter((r) => r.length > 1);
  }

  /** Agent text as the person should see it: host paths of the computer become computer paths. */
  #paths(text: string): string {
    return this.#roots.length === 0 ? text : hostPathsToComputerPaths(text, this.#roots);
  }

  /** A tool title, which may be a host path without its leading slash ("tmp/…/app.ts"). */
  #titleText(title: string): string {
    const asPath = `/${title}`;
    if (
      !title.startsWith('/') &&
      this.#roots.some((r) => asPath === r || asPath.startsWith(`${r}/`))
    )
      return this.#paths(asPath);
    return this.#paths(title);
  }

  #pathsOrNull(text: string | null): string | null {
    return text === null ? null : this.#paths(text);
  }

  beginTurn(turnId: string): void {
    this.#releaseHeld();
    this.#turnId = turnId;
    this.#text = null;
    this.#tools.clear();
    this.#terminals.clear();
    this.#plan = null;
    this.#compaction = null;
  }

  #requireTurn(): string {
    if (this.#turnId === null) throw new Error('No turn has begun');
    return this.#turnId;
  }

  #base(): { id: string; conversationId: string; turnId: string; seq: number; createdAt: number } {
    // Text held back belongs to the item before this one.
    this.#releaseHeld();
    const id = this.#deps.newId();
    this.#lastItemId = id;
    return {
      id,
      conversationId: this.#deps.conversationId,
      turnId: this.#requireTurn(),
      seq: this.#nextSeq++,
      createdAt: this.#deps.now(),
    };
  }

  #emit(item: Item): void {
    this.#deps.batcher.upsert(item);
  }

  userMessage(text: string, author: MessageAuthor | null = null): UserMessageItem {
    const item: UserMessageItem = { ...this.#base(), type: 'user-message', text, author };
    this.#emit(item);
    return item;
  }

  notice(level: NoticeItem['level'], message: string, code: string | null = null): NoticeItem {
    const item: NoticeItem = {
      ...this.#base(),
      type: 'notice',
      level,
      code,
      message: this.#paths(message),
    };
    this.#emit(item);
    return item;
  }

  approvalRequest(fields: {
    approvalId: string;
    toolCallId: string | null;
    title: string;
    toolKind: ToolKind;
    options: ApprovalOption[];
  }): ApprovalRequestItem {
    const item: ApprovalRequestItem = {
      ...this.#base(),
      type: 'approval-request',
      ...fields,
      title: this.#paths(fields.title),
      state: 'pending',
      chosenOptionId: null,
    };
    this.#emit(item);
    return item;
  }

  updateApproval(
    item: ApprovalRequestItem,
    state: ApprovalState,
    chosenOptionId: string | null,
  ): ApprovalRequestItem {
    const next: ApprovalRequestItem = { ...item, state, chosenOptionId };
    this.#emit(next);
    return next;
  }

  /** The tool call item for an agent tool call id in the current turn. */
  toolCall(toolCallId: string): ToolCallItem | undefined {
    return this.#tools.get(toolCallId);
  }

  #appendText(type: 'bot-message' | 'thought', raw: string, messageId: string | null): void {
    if (raw === '') return;
    const current = this.#text;
    const continues =
      current !== null &&
      current.item.type === type &&
      current.item.id === this.#lastItemId &&
      (messageId === null || current.messageId === null || current.messageId === messageId);
    if (!continues) this.#releaseHeld();
    // A host path may arrive in pieces: keep back what could be the start of one.
    const pending = this.#held + raw;
    const hold = this.#roots.length === 0 ? 0 : pendingRootSuffix(pending, this.#roots);
    const ready = pending.slice(0, pending.length - hold);
    const before = continues ? current.item.text : '';
    let text =
      this.#roots.length === 0 ? ready : hostPathsToComputerPaths(ready, this.#roots, before);
    const held = pending.slice(pending.length - hold);
    if (continues) {
      this.#held = held;
      if (text === '') return;
      const room = MAX_MESSAGE_CHARS - current.item.text.length;
      if (room <= 0) return; // Already cut.
      if (text.length > room) text = `${text.slice(0, room)}${CUT_MARK}`;
      const item = { ...current.item, text: current.item.text + text };
      this.#text = { item, messageId: current.messageId ?? messageId };
      this.#deps.batcher.append(item, text);
      return;
    }
    // Nothing is held here (released above), so the new item starts clean.
    if (text.length > MAX_MESSAGE_CHARS) text = `${text.slice(0, MAX_MESSAGE_CHARS)}${CUT_MARK}`;
    const item = { ...this.#base(), type, text };
    this.#held = held;
    this.#text = { item, messageId };
    this.#emit(item);
  }

  /** Adds text held back to the message it belongs to, now that nothing more will follow it. */
  #releaseHeld(): void {
    const held = this.#held;
    if (held === '') return;
    this.#held = '';
    const current = this.#text;
    if (!current || current.item.id !== this.#lastItemId) return;
    const text = hostPathsToComputerPaths(held, this.#roots, current.item.text);
    const item = { ...current.item, text: current.item.text + text };
    this.#text = { item, messageId: current.messageId };
    this.#deps.batcher.append(item, text);
  }

  #upsertTool(update: acp.ToolCall | acp.ToolCallUpdate, isNew: boolean): void {
    const existing = this.#tools.get(update.toolCallId);
    let item: ToolCallItem =
      existing ??
      ({
        ...this.#base(),
        type: 'tool-call',
        toolCallId: update.toolCallId,
        kind: 'other',
        title: '',
        status: 'pending',
        input: null,
        output: null,
        diffs: [],
        terminalOutput: null,
        locations: [],
        truncated: false,
      } satisfies ToolCallItem);
    if (isNew || update.kind !== undefined) {
      if (update.kind !== null) item = { ...item, kind: mapToolKind(update.kind) };
    }
    if (update.title !== undefined && update.title !== null)
      item = { ...item, title: this.#titleText(update.title).slice(0, MAX_TITLE_CHARS) };
    if (update.status !== undefined && update.status !== null) {
      item = { ...item, status: mapToolStatus(update.status) };
    }
    if (update.rawInput !== undefined)
      item = { ...item, input: this.#pathsOrNull(summarizeInput(update.rawInput)) };
    if (update.locations) {
      item = {
        ...item,
        locations: update.locations.slice(0, MAX_LIST_ENTRIES).map((l) => ({
          path: this.#paths(l.path).slice(0, 4096),
          line: l.line ?? null,
        })),
      };
      if (item.input === null && item.locations[0])
        item = { ...item, input: item.locations[0].path };
    }
    if (update.content) {
      const texts: string[] = [];
      const diffs: Diff[] = [];
      let diffChars = 0;
      let truncated = item.truncated;
      for (const content of update.content) {
        if (content.type === 'content') {
          texts.push(this.#paths(contentBlockToText(content.content)));
        } else if (content.type === 'diff') {
          // Many diffs are kept up to a total size; the rest are counted as truncated.
          if (diffs.length >= MAX_LIST_ENTRIES || diffChars >= MAX_DIFF_CHARS_TOTAL) {
            truncated = true;
            continue;
          }
          const oldText =
            content.oldText === undefined || content.oldText === null
              ? null
              : clipHead(content.oldText);
          const newText = clipHead(content.newText);
          diffs.push({
            path: this.#paths(content.path).slice(0, 4096),
            oldText: oldText?.text ?? null,
            newText: newText.text,
            truncated: (oldText?.clipped ?? false) || newText.clipped,
          });
          diffChars += (oldText?.text.length ?? 0) + newText.text.length;
        } else {
          let ids = this.#terminals.get(content.terminalId);
          if (!ids) {
            ids = new Set();
            this.#terminals.set(content.terminalId, ids);
          }
          ids.add(update.toolCallId);
        }
      }
      const output = clipHead(texts.join('\n'));
      truncated ||= output.clipped;
      item = { ...item, output: texts.length > 0 ? output.text : item.output, diffs, truncated };
    }
    if (update.rawOutput !== undefined && item.output === null) {
      const raw = this.#pathsOrNull(rawOutputText(update.rawOutput));
      if (raw !== null) {
        const output = clipHead(raw);
        item = { ...item, output: output.text, truncated: item.truncated || output.clipped };
      }
    }
    if (item.title === '') item = { ...item, title: 'Tool call' };
    // Some agents (OpenCode) title a file tool with its path minus the leading slash
    // ("root/hello.py"): show the computer path the location gives.
    const located = item.locations.find((l) => l.path === `/${item.title}`);
    if (located) item = { ...item, title: located.path };
    this.#tools.set(update.toolCallId, item);
    this.#emit(item);
  }

  /** Live output of a client terminal: shown on every tool call that embeds it. */
  terminalOutput(terminalId: string, output: string): void {
    const toolCallIds = this.#terminals.get(terminalId);
    if (!toolCallIds) return;
    const clipped = clipTail(this.#paths(output));
    for (const toolCallId of toolCallIds) {
      const item = this.#tools.get(toolCallId);
      if (!item || item.terminalOutput === clipped.text) continue;
      const next: ToolCallItem = {
        ...item,
        terminalOutput: clipped.text,
        truncated: item.truncated || clipped.clipped,
      };
      this.#tools.set(toolCallId, next);
      this.#emit(next);
    }
  }

  /** Applies one ACP `session/update`. Updates Kozmo does not show are ignored. */
  apply(update: acp.SessionUpdate): UpdateEffects {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        this.#appendText(
          'bot-message',
          contentBlockToText(update.content),
          update.messageId ?? null,
        );
        return {};
      case 'agent_thought_chunk':
        this.#appendText('thought', contentBlockToText(update.content), update.messageId ?? null);
        return {};
      case 'user_message_chunk':
        // Kozmo records the person's message itself; echoes are ignored.
        return {};
      case 'tool_call':
        this.#upsertTool(update, !this.#tools.has(update.toolCallId));
        return {};
      case 'tool_call_update':
        this.#upsertTool(update, !this.#tools.has(update.toolCallId));
        return {};
      case 'plan': {
        const entries: PlanEntry[] = update.entries.slice(0, MAX_LIST_ENTRIES).map((e) => ({
          content: this.#paths(e.content).slice(0, MAX_PLAN_ENTRY_CHARS),
          priority: e.priority,
          status: e.status === 'in_progress' ? 'in-progress' : e.status,
        }));
        this.#plan = this.#plan
          ? { ...this.#plan, entries }
          : { ...this.#base(), type: 'plan', entries };
        this.#emit(this.#plan);
        return {};
      }
      case 'usage_update':
        return {
          usage: {
            contextUsed: safeCount(update.used),
            contextSize: safeCount(update.size),
            costAmount: update.cost ? Math.max(0, update.cost.amount) : null,
            // Stored usage is read back through its schema: an agent's value must fit it.
            costCurrency: update.cost ? update.cost.currency.slice(0, 10) : null,
            inputTokens: null,
            outputTokens: null,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            providerId: null,
            // Claude Code names the model its usage belongs to beside the update.
            model: reportedModel(update._meta),
          },
        };
      case 'session_info_update': {
        // A conversation title is a trimmed line of 1 to 200 characters.
        const title = update.title?.trim().slice(0, 200).trim();
        return title ? { title } : {};
      }
      case 'notice': {
        const level =
          update.severity === 'error'
            ? 'error'
            : update.severity === 'warning'
              ? 'warning'
              : 'info';
        const message = update.description
          ? `${update.title}: ${update.description}`
          : update.title;
        this.notice(level, message.slice(0, 2000));
        return {};
      }
      case 'compaction_update': {
        const message =
          update.status === 'in_progress'
            ? 'Summarising the conversation to make room…'
            : update.status === 'completed'
              ? 'Summarised the conversation to make room.'
              : 'Could not summarise the conversation.';
        const level = update.status === 'failed' ? 'warning' : 'info';
        this.#compaction = this.#compaction
          ? { ...this.#compaction, message, level }
          : { ...this.#base(), type: 'notice', level, code: null, message };
        this.#emit(this.#compaction);
        return {};
      }
      default:
        // available_commands_update, current_mode_update, config_option_update,
        // compaction_summary_chunk and future kinds have no place in the transcript.
        return {};
    }
  }

  /**
   * At the end of a turn: releases streamed text held back, and marks tool calls still pending
   * or running as failed, so nothing spins after a turn ends.
   */
  settleOpenToolCalls(): void {
    this.#releaseHeld();
    for (const [id, item] of this.#tools) {
      if (item.status === 'pending' || item.status === 'running') {
        const next: ToolCallItem = { ...item, status: 'failed' };
        this.#tools.set(id, next);
        this.#emit(next);
      }
    }
  }
}
