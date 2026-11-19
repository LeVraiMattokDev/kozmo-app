// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockApi } from '../../../src/renderer/dev/mockApi';
import { createKozmoStore } from '../../../src/renderer/store/store';
import { useUi } from '../../../src/renderer/store/ui';
import { App } from '../../../src/renderer/ui/App';

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  useUi.setState({ view: 'chat', editor: { mode: 'closed' }, paletteOpen: false, toasts: [] });
});

async function renderApp(options: Parameters<typeof createMockApi>[0] = {}) {
  const { api, backend } = createMockApi({ chunkDelayMs: 1, ...options });
  const store = createKozmoStore(api);
  render(<App api={api} store={store} />);
  await act(() => store.getState().init());
  return { api, store, backend };
}

describe('App on the mock API', () => {
  it('shows the team with live states and opens the last conversation', async () => {
    await renderApp();
    const bots = await screen.findAllByTestId('bot-item');
    expect(bots).toHaveLength(5);
    expect(bots[1]?.getAttribute('aria-label')).toBe('Linus, waiting for you');
    expect(bots[3]?.getAttribute('aria-label')).toBe('Mira, computer problem');
    await screen.findByText(/Two of them raised prices this month/);
    expect(screen.getByTestId('bot-title').textContent).toBe('Ada');
    expect(screen.getByTestId('conversation-title').textContent).toBe('Competitor pricing review');
  });

  it('sends with Enter and shows the streamed reply', async () => {
    await renderApp();
    await screen.findByText(/Two of them raised prices this month/);
    const input = screen.getAllByTestId('composer-input')[0] as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'hello there' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('hello there')).toBeTruthy());
    await waitFor(
      () => expect(screen.getByTestId('turn-state').dataset['state']).toBe('completed'),
      { timeout: 8000 },
    );
    expect(document.body.textContent).toContain('Here is how I would approach');
    expect(input.value).toBe('');
  });

  it('answers a question from the bot', async () => {
    await renderApp();
    fireEvent.click((await screen.findAllByTestId('bot-item'))[1] as HTMLElement);
    const card = await screen.findByRole('group', { name: 'Linus is asking for permission' });
    fireEvent.click(within(card).getByRole('button', { name: /Allow once/ }));
    await waitFor(
      () =>
        expect(
          screen.getAllByTestId('approval').every((a) => a.dataset['state'] === 'answered'),
        ).toBe(true),
      { timeout: 8000 },
    );
  });

  it('explains why a bot cannot answer when its agent is not connected', async () => {
    await renderApp();
    fireEvent.click((await screen.findAllByTestId('bot-item'))[2] as HTMLElement);
    await screen.findByText('Gemini CLI is not connected');
    const send = screen.getAllByTestId('send').find((b) => !b.closest('[inert]'));
    expect(send?.hasAttribute('disabled')).toBe(true);
  });

  it('creates a bot from the dialog', async () => {
    const { store } = await renderApp();
    fireEvent.click(await screen.findByTestId('new-bot'));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Grace Two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create bot' }));
    await waitFor(() => expect(screen.getByTestId('bot-title').textContent).toBe('Grace Two'));
    expect(store.getState().botOrder).toHaveLength(6);
  });

  it('opens the command palette and jumps to a bot', async () => {
    await renderApp();
    await screen.findAllByTestId('bot-item');
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true });
    const input = await screen.findByTestId('palette-input');
    fireEvent.change(input, { target: { value: 'mira' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('bot-title').textContent).toBe('Mira'));
  });

  it('shows the first run to someone without bots', async () => {
    await renderApp({ seed: false });
    await screen.findByText('Welcome to Kozmo');
    fireEvent.click(screen.getByRole('button', { name: 'Skip setup' }));
    await waitFor(() => expect(screen.queryByText('Welcome to Kozmo')).toBeNull());
    expect(screen.getByText('Build your team')).toBeTruthy();
  });
});
