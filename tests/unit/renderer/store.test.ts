// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Item } from '../../../src/shared/model';
import {
  applyItemChanges,
  createKozmoStore,
  type Transcript,
} from '../../../src/renderer/store/store';
import { createMockApi } from '../../../src/renderer/dev/mockApi';

function message(id: string, seq: number, text: string): Item {
  return { id, conversationId: 'c', turnId: 't', seq, createdAt: 0, type: 'bot-message', text };
}
const empty: Transcript = { itemIds: [], items: {}, hasMore: false, loading: false };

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

describe('store with the mock API', () => {
  it('loads the team, streams a reply and handles an approval', async () => {
    const { api, backend } = createMockApi({ chunkDelayMs: 1 });
    const store = createKozmoStore(api);
    await store.getState().init();
    const state = store.getState();
    expect(state.botOrder).toHaveLength(2);
    const adaId = state.botOrder.find((id) => state.bots[id]?.name === 'Ada');
    expect(adaId).toBeDefined();
    await store.getState().selectBot(adaId ?? '');
    const conversationId = store.getState().selectedConversationId ?? '';
    expect(store.getState().transcripts[conversationId]?.itemIds).toHaveLength(4);

    await api.invoke('conversations.send', { conversationId, text: 'hello' });
    await waitFor(() => store.getState().latestTurn[conversationId]?.state === 'completed');
    const transcript = store.getState().transcripts[conversationId];
    const last = transcript?.items[transcript.itemIds.at(-1) ?? ''];
    expect(last).toMatchObject({ type: 'bot-message' });
    expect(last?.type === 'bot-message' ? last.text : '').toContain(
      'Kozmo bots work on their own computers.',
    );
    // The store and the backend agree.
    expect(transcript?.itemIds).toEqual(backend.items.get(conversationId)?.map((i) => i.id));

    await api.invoke('conversations.send', { conversationId, text: 'permission please' });
    await waitFor(() => Object.keys(store.getState().approvals).length === 1);
    expect(store.getState().activity[adaId ?? '']?.state).toBe('waiting');
    const approval = Object.values(store.getState().approvals)[0];
    await api.invoke('approvals.respond', { approvalId: approval?.id ?? '', optionId: 'allow' });
    await waitFor(() => store.getState().latestTurn[conversationId]?.state === 'completed');
    expect(store.getState().activity[adaId ?? '']?.state).toBe('idle');
    store.getState().dispose();
  });

  it('records errors from actions instead of throwing', async () => {
    const { api } = createMockApi();
    const store = createKozmoStore(api);
    await store.getState().init();
    const result = await store.getState().run(() => api.invoke('bots.get', { botId: 'missing' }));
    expect(result).toBeNull();
    expect(store.getState().lastError?.code).toBe('NOT_FOUND');
  });
});

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
