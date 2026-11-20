// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KozmoApi } from '../../../src/shared/api';
import type { Item } from '../../../src/shared/model';
import {
  applyItemChanges,
  createKozmoStore,
  orderBots,
  type Transcript,
} from '../../../src/renderer/store/store';
import { createMockApi } from '../../../src/renderer/dev/mockApi';

function message(id: string, seq: number, text: string): Item {
  return { id, conversationId: 'c', turnId: 't', seq, createdAt: 0, type: 'bot-message', text };
}
const empty: Transcript = {
  itemIds: [],
  items: {},
  hasMore: false,
  loading: false,
  loadingEarlier: false,
  error: null,
};

describe('applyItemChanges', () => {
  it('appends new items in seq order and keeps the id list when only text changes', () => {
    const one = applyItemChanges(empty, [{ op: 'upsert', item: message('a', 0, 'Hel') }]);
    expect(one?.itemIds).toEqual(['a']);
    const two = applyItemChanges(one ?? empty, [{ op: 'append', itemId: 'a', seq: 0, text: 'lo' }]);
    expect(two?.items['a']).toMatchObject({ text: 'Hello' });
    // Appends must not change the id list, so the list does not re-render.
    expect(two?.itemIds).toBe(one?.itemIds);
    const three = applyItemChanges(two ?? empty, [
      { op: 'upsert', item: message('c', 5, 'c') },
      { op: 'upsert', item: message('b', 3, 'b') },
    ]);
    expect(three?.itemIds).toEqual(['a', 'b', 'c']);
  });

  it('asks for a reload when an append targets an unknown item', () => {
    expect(applyItemChanges(empty, [{ op: 'append', itemId: 'x', seq: 0, text: 'y' }])).toBeNull();
  });
});

describe('orderBots', () => {
  it('follows the positions the core keeps, then age, without archived bots', () => {
    const bot = (id: string, position: number, createdAt: number, archived = false) =>
      ({ id, position, createdAt, archivedAt: archived ? 1 : null }) as never;
    const bots = {
      a: bot('a', 2, 1),
      b: bot('b', 0, 2),
      c: bot('c', 1, 3),
      d: bot('d', 0, 4, true),
    };
    expect(orderBots(bots)).toEqual(['b', 'c', 'a']);
    expect(orderBots({ x: bot('x', 0, 5), y: bot('y', 0, 4) })).toEqual(['y', 'x']);
  });
});

describe('store with the mock API', () => {
  it('loads the team, opens the latest conversation, streams a reply and answers a question', async () => {
    const { api, backend } = createMockApi({ chunkDelayMs: 1 });
    const store = createKozmoStore(api);
    await store.getState().init();
    const state = store.getState();
    expect(state.botOrder.map((id) => state.bots[id]?.name)).toEqual([
      'Ada',
      'Linus',
      'Grace',
      'Mira',
      'Otto',
    ]);
    const adaId = state.botOrder[0] ?? '';
    await store.getState().selectBot(adaId);
    const conversationId = store.getState().selectedConversationId ?? '';
    expect(store.getState().conversations[conversationId]?.title).toBe('Competitor pricing review');
    await waitFor(() => store.getState().transcripts[conversationId]?.loading === false);
    expect(store.getState().transcripts[conversationId]?.itemIds.length).toBeGreaterThan(5);

    await api.invoke('conversations.send', { conversationId, text: 'hello' });
    await waitFor(() => store.getState().latestTurn[conversationId]?.state === 'completed');
    const transcript = store.getState().transcripts[conversationId];
    const last = transcript?.items[transcript.itemIds.at(-1) ?? ''];
    expect(last?.type === 'bot-message' ? last.text : '').toContain('Here is how I would approach');
    // The store and the backend agree.
    expect(transcript?.itemIds).toEqual(backend.items.get(conversationId)?.map((i) => i.id));

    await api.invoke('conversations.send', { conversationId, text: 'permission please' });
    await waitFor(() => Object.values(store.getState().approvals).some((a) => a.botId === adaId));
    expect(store.getState().activity[adaId]?.state).toBe('waiting');
    const approval = Object.values(store.getState().approvals).find((a) => a.botId === adaId);
    await api.invoke('approvals.respond', { approvalId: approval?.id ?? '', optionId: 'allow' });
    await waitFor(() => store.getState().latestTurn[conversationId]?.state === 'completed');
    expect(store.getState().activity[adaId]?.state).toBe('idle');
    store.getState().dispose();
  });

  it('switches back to the conversation last open for a bot without waiting', async () => {
    const { api } = createMockApi({ chunkDelayMs: 1 });
    const store = createKozmoStore(api);
    await store.getState().init();
    const [ada, linus] = store.getState().botOrder;
    await store.getState().selectBot(ada ?? '');
    await store.getState().loadConversations(ada ?? '');
    const second = store.getState().conversationsByBot[ada ?? '']?.[1] ?? '';
    await store.getState().selectConversation(second);
    await store.getState().selectBot(linus ?? '');
    void store.getState().selectBot(ada ?? '');
    // Synchronously selected, from what is already known.
    expect(store.getState().selectedConversationId).toBe(second);
    store.getState().dispose();
  });

  it('marks a reply in a conversation the person is not looking at as unread', async () => {
    const { api } = createMockApi({ chunkDelayMs: 1 });
    const store = createKozmoStore(api);
    await store.getState().init();
    const [ada, linus] = store.getState().botOrder;
    await store.getState().selectBot(ada ?? '');
    const conversationId = store.getState().selectedConversationId ?? '';
    await api.invoke('conversations.send', { conversationId, text: 'hello' });
    await store.getState().selectBot(linus ?? '');
    await waitFor(() => store.getState().latestTurn[conversationId]?.state === 'completed');
    expect(store.getState().unread[conversationId]).toBe(true);
    await store.getState().selectBot(ada ?? '');
    expect(store.getState().unread[conversationId]).toBeUndefined();
    store.getState().dispose();
  });

  it('records errors from actions instead of throwing', async () => {
    const { api } = createMockApi();
    const store = createKozmoStore(api);
    await store.getState().init();
    const result = await store.getState().run(() => api.invoke('bots.get', { botId: 'missing' }));
    expect(result).toBeNull();
    expect(store.getState().lastError?.code).toBe('NOT_FOUND');
    store.getState().dispose();
  });

  it('keeps the person’s order of bots', async () => {
    const { api } = createMockApi();
    const store = createKozmoStore(api);
    await store.getState().init();
    const [first, second] = store.getState().botOrder;
    store.getState().reorderBot(second ?? '', 0);
    expect(store.getState().botOrder.slice(0, 2)).toEqual([second, first]);
    // Kept by the core: a fresh store over the same backend sees the same order.
    const again = createKozmoStore(api);
    await again.getState().init();
    await waitFor(() => again.getState().botOrder[0] === second);
    again.getState().dispose();
    store.getState().dispose();
  });
});

async function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('loading earlier items', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies an earlier page at the start of a frame, not whenever it arrives', async () => {
    const { api } = createMockApi({ chunkDelayMs: 1 });
    const page = { items: [message('e', 0, 'early')], hasMore: false };
    const wrapped: KozmoApi = {
      on: (name, listener) => api.on(name, listener),
      invoke: ((name, input) =>
        name === 'conversations.items'
          ? Promise.resolve(page)
          : api.invoke(name, input)) as KozmoApi['invoke'],
    };
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    const store = createKozmoStore(wrapped);
    store.setState({
      transcripts: {
        c: { ...empty, itemIds: ['b'], items: { b: message('b', 1, 'b') }, hasMore: true },
      },
    });
    const loading = store.getState().loadEarlier('c');
    // The page has arrived; it waits for the next frame instead of rendering mid-frame.
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(store.getState().transcripts['c']?.itemIds).toEqual(['b']);
    frames[0]?.(performance.now());
    await loading;
    expect(store.getState().transcripts['c']?.itemIds).toEqual(['e', 'b']);
  });
});
