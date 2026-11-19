import type { Item, ItemChange } from '../../shared/model';

/** About one display frame. */
export const FRAME_MS = 16;

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realScheduler: Scheduler = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

interface Pending {
  /** Latest full state of the item. */
  item: Item;
  /** True when the renderer must receive the full item (new, or a non-text field changed). */
  upsert: boolean;
  /** Text appended since the last flush, when only text was appended. */
  appended: string;
}

export interface BatcherOutput {
  /** Persists the latest state of items. Called before `deliver`, in the same flush. */
  persist(items: readonly Item[]): void;
  /** Sends one `item.upsert` event. */
  deliver(conversationId: string, changes: ItemChange[]): void;
}

/**
 * Collects transcript changes and flushes them at most once per frame per conversation: one
 * database transaction, then one event. Text appends to an item the renderer already has are
 * sent as appends, so a long streaming message does not cross the IPC boundary every frame.
 */
export class ItemBatcher {
  readonly #pending = new Map<string, Map<string, Pending>>();
  readonly #timers = new Map<string, unknown>();
  readonly #output: BatcherOutput;
  readonly #scheduler: Scheduler;
  readonly #frameMs: number;

  constructor(output: BatcherOutput, scheduler: Scheduler = realScheduler, frameMs = FRAME_MS) {
    this.#output = output;
    this.#scheduler = scheduler;
    this.#frameMs = frameMs;
  }

  /** A new item, or any change other than appending text. */
  upsert(item: Item): void {
    const pending = this.#slot(item.conversationId);
    const existing = pending.get(item.id);
    pending.set(item.id, { item, upsert: true, appended: existing?.appended ?? '' });
    this.#schedule(item.conversationId);
  }

  /** `item` is the full state after appending `text` to its `text` field. */
  append(item: Item, text: string): void {
    const pending = this.#slot(item.conversationId);
    const existing = pending.get(item.id);
    if (existing) {
      existing.item = item;
      existing.appended += text;
    } else {
      pending.set(item.id, { item, upsert: false, appended: text });
    }
    this.#schedule(item.conversationId);
  }

  #slot(conversationId: string): Map<string, Pending> {
    let pending = this.#pending.get(conversationId);
    if (!pending) {
      pending = new Map();
      this.#pending.set(conversationId, pending);
    }
    return pending;
  }

  #schedule(conversationId: string): void {
    if (this.#timers.has(conversationId)) return;
    this.#timers.set(
      conversationId,
      this.#scheduler.setTimeout(() => this.flush(conversationId), this.#frameMs),
    );
  }

  /** Flushes one conversation now. Call before emitting anything that must follow its items. */
  flush(conversationId: string): void {
    const timer = this.#timers.get(conversationId);
    if (timer !== undefined) {
      this.#scheduler.clearTimeout(timer);
      this.#timers.delete(conversationId);
    }
    const pending = this.#pending.get(conversationId);
    if (!pending || pending.size === 0) return;
    this.#pending.delete(conversationId);
    const entries = [...pending.values()].sort((a, b) => a.item.seq - b.item.seq);
    this.#output.persist(entries.map((e) => e.item));
    const changes: ItemChange[] = entries.map((e) =>
      e.upsert
        ? { op: 'upsert', item: e.item }
        : { op: 'append', itemId: e.item.id, seq: e.item.seq, text: e.appended },
    );
    this.#output.deliver(conversationId, changes);
  }

  flushAll(): void {
    for (const conversationId of [...this.#pending.keys()]) this.flush(conversationId);
  }
}
