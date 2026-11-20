// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createMockApi } from '../../../src/renderer/dev/mockApi';
import { createKozmoStore } from '../../../src/renderer/store/store';

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  setVisibility('visible');
  localStorage.clear();
});

describe('unread marks', () => {
  it('clears the open conversation once the window is shown again', async () => {
    const { api, backend } = createMockApi({ chunkDelayMs: 1 });
    const store = createKozmoStore(api);
    await store.getState().init();
    const botId = store.getState().botOrder[0] ?? '';
    await store.getState().selectBot(botId);
    const conversationId = store.getState().selectedConversationId ?? '';
    const turn = store.getState().latestTurn[conversationId];
    expect(turn).toBeDefined();
    if (!turn) return;

    setVisibility('hidden');
    backend.emit('turn.changed', { turn: { ...turn, id: 'later', state: 'completed' } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(store.getState().unread[conversationId]).toBe(true);

    setVisibility('visible');
    expect(store.getState().unread[conversationId]).toBeUndefined();
    store.getState().dispose();
  });
});
