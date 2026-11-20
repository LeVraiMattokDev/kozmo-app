import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { KozmoApi } from '../shared/api';
import { createApiClient } from '../shared/ipc';
import { setClipboardWriter } from './lib/clipboard';
import { createKozmoStore } from './store/store';
import { App } from './ui/App';
import './styles.css';

async function createApi(): Promise<KozmoApi | null> {
  const onListenerError = (event: string, error: unknown): void => {
    console.error(`Listener for ${event} failed`, error);
  };
  if (window.kozmo) return createApiClient(window.kozmo, onListenerError);
  // `npm run dev:ui`: the mock is only bundled in that mode. URL parameters pick a scenario,
  // for example `?seed=empty&engine=missing` for the first run.
  if (import.meta.env.MODE === 'mock') {
    const { createMockApi, mockOptionsFromSearch } = await import('./dev/mockApi');
    const mock = createMockApi({ ...mockOptionsFromSearch(location.search), onListenerError });
    // For poking at the simulated core from the browser console.
    (window as unknown as { kozmoMock: unknown }).kozmoMock = mock.backend;
    return mock.api;
  }
  return null;
}

async function boot(): Promise<void> {
  const container = document.getElementById('root');
  if (!container) return;
  const root = createRoot(container);
  const api = await createApi();
  if (!api) {
    root.render(<p style={{ padding: 24 }}>Kozmo’s interface runs inside the Kozmo app.</p>);
    return;
  }
  setClipboardWriter((text) => api.invoke('system.copyText', { text }).then(() => undefined));
  const store = createKozmoStore(api);
  root.render(
    <StrictMode>
      <App api={api} store={store} />
    </StrictMode>,
  );
  await store.getState().init();
  // Marks the first frame after the data arrived; read by the performance tests.
  requestAnimationFrame(() => performance.mark('kozmo:interactive'));
}

void boot();
