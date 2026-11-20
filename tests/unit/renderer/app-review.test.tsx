// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockApi } from '../../../src/renderer/dev/mockApi';
import { createKozmoStore } from '../../../src/renderer/store/store';
import { useUi } from '../../../src/renderer/store/ui';
import { createActions } from '../../../src/renderer/ui/actions';
import { App } from '../../../src/renderer/ui/App';

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    view: 'chat',
    editor: { mode: 'closed' },
    paletteOpen: false,
    toasts: [],
    queues: {},
  });
});

async function renderApp(options: Parameters<typeof createMockApi>[0] = {}) {
  const { api, backend } = createMockApi({ chunkDelayMs: 1, ...options });
  const store = createKozmoStore(api);
  render(<App api={api} store={store} />);
  await act(() => store.getState().init());
  return { api, store, backend };
}

describe('review fixes', () => {
  it('makes one conversation when New conversation is pressed twice at once', async () => {
    const { api } = createMockApi({ chunkDelayMs: 1 });
    const store = createKozmoStore(api);
    await store.getState().init();
    const botId = store.getState().botOrder[0] ?? '';
    const before = (await api.invoke('conversations.list', { botId, includeArchived: false }))
      .length;
    const actions = createActions(api, store);
    await Promise.all([actions.newConversation(botId), actions.newConversation(botId)]);
    const after = (await api.invoke('conversations.list', { botId, includeArchived: false }))
      .length;
    expect(after).toBe(before + 1);
    store.getState().dispose();
  });

});
