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
  it('keeps Ctrl+digit from switching bots behind an open dialog', async () => {
    const { store } = await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    const first = store.getState().selectedBotId;
    act(() => useUi.getState().setEditor({ mode: 'create' }));
    await screen.findByRole('dialog', { name: 'New bot' });
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', ctrlKey: true });
    expect(store.getState().selectedBotId).toBe(first);
  });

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

  it('gives back the first message of a new conversation when sending it fails', async () => {
    const { api, store } = await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    await act(() => store.getState().selectConversation(null));
    const invoke = api.invoke.bind(api);
    let fail = true;
    api.invoke = (name: string, input: unknown) =>
      name === 'conversations.send' && fail
        ? Promise.reject(new Error('offline'))
        : invoke(name as never, input as never);
    const input = document.querySelector<HTMLTextAreaElement>(
      '[data-conversation="new"] [data-testid="composer-input"]',
    );
    if (!input) throw new Error('No composer');
    fireEvent.change(input, { target: { value: 'please keep me' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe('please keep me');
    // Sending again uses the conversation the first attempt made.
    const botId = store.getState().selectedBotId ?? '';
    const count = (await invoke('conversations.list', { botId, includeArchived: false })).length;
    fail = false;
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(store.getState().selectedConversationId).not.toBeNull());
    expect((await invoke('conversations.list', { botId, includeArchived: false })).length).toBe(
      count,
    );
  });

  it('sends a queued message when the turn ends even while Settings is open', async () => {
    const { api, store } = await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    const conversationId = store.getState().selectedConversationId ?? '';
    act(() => useUi.getState().setView('settings'));
    await act(() => api.invoke('conversations.send', { conversationId, text: 'hello' }));
    act(() => useUi.getState().enqueue(conversationId, 'after that, this'));
    await waitFor(
      async () => {
        const page = await api.invoke('conversations.items', {
          conversationId,
          beforeSeq: null,
          limit: 50,
        });
        expect(
          page.items.some((i) => i.type === 'user-message' && i.text === 'after that, this'),
        ).toBe(true);
      },
      { timeout: 10_000 },
    );
    expect(useUi.getState().queues[conversationId] ?? []).toHaveLength(0);
  });

  it('says where a bot works when a conversation is empty', async () => {
    const { store } = await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    const local = store
      .getState()
      .botOrder.find(
        (id) =>
          store.getState().computers[store.getState().bots[id]?.computerId ?? '']?.kind === 'local',
      );
    if (!local) throw new Error('The mock has no bot on this machine');
    await act(() => store.getState().selectBot(local));
    await act(() => store.getState().selectConversation(null));
    const view = document.querySelector('[data-conversation="new"]');
    expect(view?.textContent).toContain('works in a folder on this machine');
    expect(view?.textContent).not.toContain('its own computer');
  });

  it('closes the shortcuts dialog with one Escape and gives focus back', async () => {
    const { store } = await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    const conversationId = store.getState().selectedConversationId ?? '';
    const input = document.querySelector<HTMLTextAreaElement>(
      `[data-conversation="${conversationId}"] [data-testid="composer-input"]`,
    );
    if (!input) throw new Error('No composer');
    input.focus();
    act(() => useUi.getState().setShortcutsOpen(true));
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(document.activeElement?.getAttribute('aria-label')).not.toBe('Close');
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it('gives focus to the message box when a dialog opened from the palette closes', async () => {
    const { store } = await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    const conversationId = store.getState().selectedConversationId ?? '';
    act(() => useUi.getState().setEditor({ mode: 'create' }));
    const dialog = await screen.findByRole('dialog', { name: 'New bot' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(
        document.activeElement?.closest(`[data-conversation="${conversationId}"]`),
      ).not.toBeNull(),
    );
  });

  it('moves between bots of the team with the arrow keys', async () => {
    await renderApp();
    const bots = await screen.findAllByTestId('bot-item');
    bots[0]?.focus();
    fireEvent.keyDown(bots[0] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(bots[1]);
    fireEvent.keyDown(bots[1] as HTMLElement, { key: 'End' });
    expect(document.activeElement).toBe(bots[bots.length - 1]);
    fireEvent.keyDown(bots[bots.length - 1] as HTMLElement, { key: 'Home' });
    expect(document.activeElement).toBe(bots[0]);
  });

  it('says why Send again did not work', async () => {
    const { api, store } = await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    const conversationId = store.getState().selectedConversationId ?? '';
    await act(() => api.invoke('conversations.send', { conversationId, text: 'crash now' }));
    const retry = await screen.findByRole('button', { name: 'Send again' }, { timeout: 8000 });
    const invoke = api.invoke.bind(api);
    api.invoke = ((name: string, input: unknown) =>
      name === 'conversations.send'
        ? Promise.reject(new Error('offline'))
        : invoke(name as never, input as never)) as typeof api.invoke;
    fireEvent.click(retry);
    await waitFor(() => expect(useUi.getState().toasts.length).toBeGreaterThan(0));
  });

  it('tells a missing container engine from a stopped one in the message box', async () => {
    await renderApp({ engine: 'missing' });
    await screen.findByText(/Two of them raised prices this month/);
    expect(await screen.findAllByText('No container engine found')).not.toHaveLength(0);
    expect(screen.queryByText('The container engine is not running')).toBeNull();
  });

  it('announces once that a reply is done', async () => {
    const { api, store } = await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    const conversationId = store.getState().selectedConversationId ?? '';
    await act(() => api.invoke('conversations.send', { conversationId, text: 'hello' }));
    const status = document.querySelector(
      `[data-conversation="${conversationId}"] [data-testid="turn-state"]`,
    );
    await waitFor(() => expect(status?.getAttribute('data-state')).toBe('completed'), {
      timeout: 8000,
    });
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(status?.textContent).toBe('Done');
  });
});
