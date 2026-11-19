// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMockApi } from '../../../src/renderer/dev/mockApi';
import { createKozmoStore } from '../../../src/renderer/store/store';
import { App } from '../../../src/renderer/ui/App';

afterEach(cleanup);

async function renderApp() {
  const { api } = createMockApi({ chunkDelayMs: 1 });
  const store = createKozmoStore(api);
  render(<App api={api} store={store} />);
  await act(() => store.getState().init());
  return { api, store };
}

describe('App on the mock API', () => {
  it('shows the team and a conversation, and sends a message', async () => {
    await renderApp();
    const bots = await screen.findAllByTestId('bot-item');
    expect(bots.map((b) => within(b).getByText(/Ada|Linus/).textContent)).toEqual(['Ada', 'Linus']);
    fireEvent.click(bots[0] as HTMLElement);
    await screen.findByText(/Three things changed/);
    expect(screen.getAllByTestId('item')).toHaveLength(4);

    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'hello there' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getAllByTestId('bot-message')).toHaveLength(2));
    await waitFor(() =>
      expect(screen.getByTestId('turn-state').dataset['state']).toBe('completed'),
    );
    expect(screen.getAllByTestId('bot-message').at(-1)?.textContent).toContain('Kozmo bots work');
    expect((input as HTMLTextAreaElement).value).toBe('');
  });

  it('shows an approval and its answer', async () => {
    await renderApp();
    fireEvent.click((await screen.findAllByTestId('bot-item'))[0] as HTMLElement);
    await screen.findByText(/Three things changed/);
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: 'needs permission' } });
    fireEvent.click(screen.getByTestId('send'));
    const allow = await screen.findByRole('button', { name: 'Allow once' });
    expect(screen.getByTestId('approval').dataset['state']).toBe('pending');
    fireEvent.click(allow);
    await waitFor(() => expect(screen.getByTestId('approval').dataset['state']).toBe('answered'));
    await waitFor(() =>
      expect(screen.getByTestId('turn-state').dataset['state']).toBe('completed'),
    );
  });

  it('creates a bot from the dialog', async () => {
    await renderApp();
    fireEvent.click(await screen.findByTestId('new-bot'));
    fireEvent.change(await screen.findByTestId('bot-name-input'), { target: { value: 'Grace' } });
    fireEvent.click(screen.getByTestId('create-bot'));
    await waitFor(() => expect(screen.getByTestId('bot-title').textContent).toBe('Grace'));
    expect(screen.getAllByTestId('bot-item')).toHaveLength(3);
  });
});
