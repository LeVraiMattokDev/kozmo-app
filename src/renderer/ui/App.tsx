import { useEffect } from 'react';
import type { KozmoApi } from '../../shared/api';
import { ApiContext, StoreContext, useKozmo, type KozmoStore } from '../store/store';
import { BotRail } from './BotRail';
import { ConversationView } from './ConversationView';

export function App({ api, store }: { api: KozmoApi; store: KozmoStore }) {
  useEffect(() => () => store.getState().dispose(), [store]);
  return (
    <ApiContext.Provider value={api}>
      <StoreContext.Provider value={store}>
        <Shell />
      </StoreContext.Provider>
    </ApiContext.Provider>
  );
}

function Shell() {
  const ready = useKozmo((s) => s.ready);
  const startupError = useKozmo((s) => s.appInfo?.startupError ?? null);
  const theme = useKozmo((s) => s.settings?.theme ?? 'system');

  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset['theme'];
    else document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  if (!ready) return <div className="p-6 text-muted">Starting…</div>;
  if (startupError) {
    return (
      <div role="alert" className="p-6">
        <h1 className="text-lg font-semibold">Kozmo cannot open its data</h1>
        <p className="mt-2 text-muted">{startupError.message}</p>
      </div>
    );
  }
  return (
    <div className="grid h-full grid-cols-[240px_1fr] bg-bg text-text">
      <BotRail />
      <main className="flex min-h-0 flex-col">
        <ErrorBanner />
        <ConversationView />
      </main>
    </div>
  );
}

function ErrorBanner() {
  const error = useKozmo((s) => s.lastError);
  const clear = useKozmo((s) => s.clearError);
  if (!error) return null;
  return (
    <div
      role="alert"
      data-testid="error-banner"
      className="flex items-center gap-3 border-b border-line bg-surface-2 px-4 py-2 text-danger"
    >
      <span className="flex-1">{error.message}</span>
      <button type="button" className="text-muted underline" onClick={clear}>
        Dismiss
      </button>
    </div>
  );
}
