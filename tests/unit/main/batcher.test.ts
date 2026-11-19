import { describe, expect, it } from 'vitest';
import type { Item, ItemChange } from '../../../src/shared/model';
import { ItemBatcher, type Scheduler } from '../../../src/main/agents/batcher';

class ManualScheduler implements Scheduler {
  readonly timers = new Map<number, () => void>();
  #next = 1;
  setTimeout(fn: () => void): unknown {
    const id = this.#next++;
    this.timers.set(id, fn);
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  tick(): void {
    const due = [...this.timers.values()];
    this.timers.clear();
    for (const fn of due) fn();
  }
}

function message(id: string, seq: number, text: string, conversationId = 'c1'): Item {
  return { id, conversationId, turnId: 't', seq, createdAt: 0, type: 'bot-message', text };
}

function setup() {
  const scheduler = new ManualScheduler();
  const persisted: Item[][] = [];
  const delivered: { conversationId: string; changes: ItemChange[] }[] = [];
  const batcher = new ItemBatcher(
    {
      persist: (items) => persisted.push([...items]),
      deliver: (conversationId, changes) => delivered.push({ conversationId, changes }),
    },
    scheduler,
  );
  return { scheduler, persisted, delivered, batcher };
}

describe('ItemBatcher', () => {
  it('sends nothing until the frame ends, then one event per conversation', () => {
    const { scheduler, delivered, batcher } = setup();
    batcher.upsert(message('a', 0, 'Hel'));
    batcher.append(message('a', 0, 'Hello'), 'lo');
    batcher.upsert(message('x', 0, 'other', 'c2'));
    expect(delivered).toEqual([]);
    expect(scheduler.timers.size).toBe(2);
    scheduler.tick();
    expect(delivered).toHaveLength(2);
    expect(delivered[0]).toEqual({
      conversationId: 'c1',
      changes: [{ op: 'upsert', item: message('a', 0, 'Hello') }],
    });
  });

  it('sends appends for items already delivered, concatenated per frame', () => {
    const { scheduler, delivered, persisted, batcher } = setup();
    batcher.upsert(message('a', 0, 'Hel'));
    scheduler.tick();
    batcher.append(message('a', 0, 'Hello'), 'lo');
    batcher.append(message('a', 0, 'Hello world'), ' world');
    scheduler.tick();
    expect(delivered[1]?.changes).toEqual([
      { op: 'append', itemId: 'a', seq: 0, text: 'lo world' },
    ]);
    // Storage always gets the full item.
    expect(persisted[1]).toEqual([message('a', 0, 'Hello world')]);
  });

  it('orders changes by seq and persists before delivering', () => {
    const order: string[] = [];
    const scheduler = new ManualScheduler();
    const batcher = new ItemBatcher(
      {
        persist: () => order.push('persist'),
        deliver: (_, changes) =>
          order.push(
            `deliver ${changes.map((c) => (c.op === 'upsert' ? c.item.seq : c.seq)).join(',')}`,
          ),
      },
      scheduler,
    );
    batcher.upsert(message('b', 2, 'b'));
    batcher.upsert(message('a', 1, 'a'));
    batcher.upsert(message('c', 3, 'c'));
    scheduler.tick();
    expect(order).toEqual(['persist', 'deliver 1,2,3']);
  });

  it('flushes immediately on demand and cancels the timer', () => {
    const { scheduler, delivered, batcher } = setup();
    batcher.upsert(message('a', 0, 'x'));
    batcher.flush('c1');
    expect(delivered).toHaveLength(1);
    expect(scheduler.timers.size).toBe(0);
    batcher.flush('c1');
    expect(delivered).toHaveLength(1);
  });

  it('turns an append after an upsert in the same frame into one upsert', () => {
    const { scheduler, delivered, batcher } = setup();
    batcher.upsert(message('a', 0, 'x'));
    scheduler.tick();
    batcher.append(message('a', 0, 'xy'), 'y');
    batcher.upsert({ ...message('a', 0, 'xy') });
    scheduler.tick();
    expect(delivered[1]?.changes).toEqual([{ op: 'upsert', item: message('a', 0, 'xy') }]);
  });
});
