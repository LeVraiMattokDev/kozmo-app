import * as Tooltip from '@radix-ui/react-tooltip';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { KozmoApi } from '../../shared/api';
import { isString, readPref, writePref } from '../lib/persist';
import {
  ApiContext,
  StoreContext,
  useApi,
  useKozmo,
  transcriptLoadedListeners,
  useKozmoStore,
  type KozmoStore,
  type Transcript,
} from '../store/store';
import { parseMarkdown } from '../lib/markdown/parse';
import { PANEL, RAIL, useUi } from '../store/ui';
import { ActionsContext, createActions } from './actions';
import { QueueSenders } from './conversation/Composer';
import { Workspace } from './conversation/Workspace';
import { GlobalShortcuts } from './frame/GlobalShortcuts';
import { KozmoMark } from './frame/Logo';
import { Rail } from './frame/Rail';
import { Resizer } from './frame/Resizer';
import { Toasts } from './frame/Toasts';
import { useMediaQuery } from './hooks';
import { CommandPalette } from './palette/CommandPalette';
import { ShortcutsDialog } from './palette/ShortcutsDialog';
import { Button } from './primitives/Button';
import { EmptyState, Skeleton } from './primitives/States';

const ComputerPanel = lazy(() => import('./computer/ComputerPanel'));
const ConnectionsPage = lazy(() => import('./connections/ConnectionsPage'));
const SettingsPage = lazy(() => import('./settings/SettingsPage'));
const UsagePage = lazy(() => import('./usage/UsagePage'));
const BotEditor = lazy(() => import('./bots/BotEditor'));
const FirstRun = lazy(() => import('./firstrun/FirstRun'));

export function App({ api, store }: { api: KozmoApi; store: KozmoStore }) {
  const actions = useMemo(() => createActions(api, store), [api, store]);
  // The store lives as long as the page; whoever creates it disposes of it (tests do).
  return (
    <ApiContext.Provider value={api}>
      <StoreContext.Provider value={store}>
        <ActionsContext.Provider value={actions}>
          <Tooltip.Provider delayDuration={500} skipDelayDuration={200}>
            <Shell />
          </Tooltip.Provider>
        </ActionsContext.Provider>
      </StoreContext.Provider>
    </ApiContext.Provider>
  );
}

function useTheme(): void {
  const theme = useKozmo((s) => s.settings?.theme ?? 'system');
  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset['theme'];
    else document.documentElement.dataset['theme'] = theme;
  }, [theme]);
}

/** macOS draws its traffic lights over the top-left corner; leave room unless full screen. */
function useTitleBar(): boolean {
  const api = useApi();
  const platform = useKozmo((s) => s.appInfo?.platform ?? null);
  const [fullScreen, setFullScreen] = useState(false);
  const inset = platform === 'darwin' && !fullScreen;
  useEffect(() => {
    if (platform !== 'darwin') return;
    let live = true;
    void api.invoke('window.getState', {}).then((state) => {
      if (live) setFullScreen(state.fullScreen);
    });
    const off = api.on('window.changed', ({ state }) => setFullScreen(state.fullScreen));
    return () => {
      live = false;
      off();
    };
  }, [api, platform]);
  useEffect(() => {
    if (platform === 'darwin') document.documentElement.dataset['titlebar'] = 'inset';
    else delete document.documentElement.dataset['titlebar'];
  }, [platform]);
  return inset;
}

function Shell() {
  const ready = useKozmo((s) => s.ready);
  const startupError = useKozmo((s) => s.appInfo?.startupError ?? null);
  useTheme();

  if (!ready) return <Splash />;
  if (startupError) {
    return (
      <div role="alert" className="flex h-full items-center justify-center bg-bg p-8">
        <div className="flex max-w-[440px] flex-col items-center gap-4 text-center">
          <KozmoMark size={40} className="text-fg-3" />
          <h1 className="text-xl font-semibold text-fg">Kozmo cannot open its data</h1>
          <p className="text-sm text-fg-2">{startupError.message}</p>
          <p className="text-xs text-fg-3">
            Nothing was changed. Quit Kozmo, and open it again once the problem is solved.
          </p>
        </div>
      </div>
    );
  }
  return <Frame />;
}

function Frame() {
  const store = useKozmoStore();
  const macInset = useTitleBar();
  const view = useUi((s) => s.view);
  const railWidth = useUi((s) => s.railWidth);
  const railCollapsed = useUi((s) => s.railCollapsed);
  const panelOpen = useUi((s) => s.panelOpen);
  const panelWidth = useUi((s) => s.panelWidth);
  const editorOpen = useUi((s) => s.editor.mode !== 'closed');
  const selectedBotId = useKozmo((s) => s.selectedBotId);
  const hasBots = useKozmo((s) => s.botOrder.length > 0);
  const showFirstRun = useKozmo(
    (s) => s.firstRun !== null && !s.firstRun.completed && s.botOrder.length === 0,
  );
  const firstRunDismissed = useUi((s) => s.firstRunDismissed);
  const narrow = useMediaQuery('(max-width: 899px)');
  const overlayPanel = useMediaQuery('(max-width: 1099px)');
  const collapsed = railCollapsed || narrow;

  // Start where the person left off, then fetch what switching will need.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const s = store.getState();
    const saved = readPref('selectedBot', '', isString);
    const target = s.bots[saved] && s.bots[saved].archivedAt === null ? saved : s.botOrder[0];
    if (target) void s.selectBot(target);
    s.prefetch();
  }, [store]);
  useEffect(() => {
    if (selectedBotId) writePref('selectedBot', selectedBotId);
  }, [selectedBotId]);

  // Parse the last messages of each loaded transcript in idle time, so opening it only renders.
  useEffect(() => {
    const prepare = (transcript: Transcript): void => {
      const ids = transcript.itemIds.slice(-24);
      const run = (): void => {
        for (const id of ids) {
          const item = transcript.items[id];
          if (item?.type === 'bot-message') parseMarkdown(item.id, item.text);
        }
      };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1000 });
      else setTimeout(run, 50);
    };
    transcriptLoadedListeners.add(prepare);
    return () => {
      transcriptLoadedListeners.delete(prepare);
    };
  }, []);

  // The engine going away or coming back is news for anyone with a bot in an isolated computer.
  useEffect(
    () =>
      store.subscribe((state, previous) => {
        const now = state.engine;
        const before = previous.engine;
        if (!now || !before || now.state === before.state) return;
        const hasContainers = Object.values(state.computers).some((c) => c.kind === 'container');
        if (!hasContainers) return;
        const name = now.name ?? before.name ?? 'The container engine';
        if (before.state === 'found' && (now.state === 'missing' || now.state === 'error'))
          useUi.getState().toast({
            tone: 'error',
            title: `${name} stopped`,
            message:
              'Bots with their own computer wait until it is back. Kozmo reconnects by itself.',
          });
        else if (now.state === 'found' && previous.engineSeen && before.state !== 'checking')
          useUi.getState().toast({ tone: 'success', title: `${name} is back` });
      }),
    [store],
  );

  // Errors recorded by store actions become toasts.
  const errorSerial = useKozmo((s) => s.errorSerial);
  useEffect(() => {
    const error = store.getState().lastError;
    if (errorSerial > 0 && error) {
      useUi.getState().toastError(error);
      store.getState().clearError();
    }
  }, [errorSerial, store]);

  // The computer panel mounts on first open and then stays, hidden, so terminals survive.
  const [panelMounted, setPanelMounted] = useState(panelOpen);
  if (panelOpen && !panelMounted) setPanelMounted(true);
  const panelVisible = panelOpen && view === 'chat' && selectedBotId !== null;
  const screenFull = useUi((s) => s.screenFull) && panelVisible;

  const railPx = collapsed ? RAIL.collapsed : railWidth;

  return (
    <div
      data-frame
      data-first-run={showFirstRun && !firstRunDismissed}
      className="flex h-full overflow-hidden bg-bg text-fg"
    >
      <GlobalShortcuts />
      <QueueSenders />
      <aside className="relative h-full shrink-0" style={{ width: railPx }} aria-label="Sidebar">
        <Rail collapsed={collapsed} macInset={macInset} />
        {collapsed ? null : (
          <Resizer
            label="Resize the team"
            side="right"
            value={railWidth}
            min={RAIL.min}
            max={RAIL.max}
            onCommit={(width) => useUi.getState().setRailWidth(width)}
            onToggle={() => useUi.getState().setRailCollapsed(true)}
          />
        )}
      </aside>

      <main className="relative flex min-w-0 flex-1 flex-col [contain:layout_paint]" id="main">
        {view === 'connections' ? (
          <Suspense fallback={<PageFallback />}>
            <ConnectionsPage />
          </Suspense>
        ) : view === 'usage' ? (
          <Suspense fallback={<PageFallback />}>
            <UsagePage />
          </Suspense>
        ) : view === 'settings' ? (
          <Suspense fallback={<PageFallback />}>
            <SettingsPage />
          </Suspense>
        ) : selectedBotId ? (
          <Workspace botId={selectedBotId} />
        ) : (
          <NoBotSelected hasBots={hasBots} />
        )}
      </main>

      {panelMounted && selectedBotId ? (
        <aside
          aria-label="Computer"
          hidden={!panelVisible}
          className={
            screenFull
              ? 'fixed inset-0 z-30 bg-rail'
              : overlayPanel
                ? 'anim-panel-in absolute top-0 right-0 bottom-0 z-30 border-l border-line bg-rail shadow-(--shadow-pop)'
                : 'anim-panel-in relative h-full shrink-0 border-l border-line bg-rail [contain:layout_paint]'
          }
          style={
            screenFull
              ? undefined
              : { width: overlayPanel ? `min(${panelWidth}px, calc(100vw - 72px))` : panelWidth }
          }
        >
          <Resizer
            label="Resize the computer panel"
            side="left"
            value={panelWidth}
            min={PANEL.min}
            max={PANEL.max}
            onCommit={(width) => useUi.getState().setPanelWidth(width)}
            onToggle={() => useUi.getState().setPanelOpen(false)}
          />
          <Suspense fallback={<PanelFallback />}>
            <ComputerPanel botId={selectedBotId} visible={panelVisible} />
          </Suspense>
        </aside>
      ) : null}

      <CommandPalette />
      <ShortcutsDialog />
      {editorOpen ? (
        <Suspense fallback={null}>
          <BotEditor />
        </Suspense>
      ) : null}
      {showFirstRun && !firstRunDismissed ? (
        <Suspense fallback={<div className="fixed inset-0 z-40 bg-bg" />}>
          <FirstRun />
        </Suspense>
      ) : null}
      <Toasts />
    </div>
  );
}

function NoBotSelected({ hasBots }: { hasBots: boolean }) {
  const newBot = () => useUi.getState().setEditor({ mode: 'create' });
  return (
    <div className="drag-region flex flex-1 items-center justify-center">
      {hasBots ? (
        <EmptyState icon={<KozmoMark size={36} />} title="Pick a bot">
          Choose someone from your team on the left to see what they are doing.
        </EmptyState>
      ) : (
        <EmptyState
          icon={<KozmoMark size={40} className="text-accent" />}
          title="Build your team"
          action={
            <Button variant="primary" onClick={newBot}>
              New bot
            </Button>
          }
        >
          A bot has a face, a job and its own computer. Make one and give it something to do.
        </EmptyState>
      )}
    </div>
  );
}

function Splash() {
  return (
    <div className="flex h-full bg-bg" aria-busy="true" aria-label="Kozmo is starting">
      <div className="flex w-[248px] shrink-0 flex-col gap-3 border-r border-line bg-rail p-4">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="mt-4 h-8 w-full" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-full" />
            <Skeleton className="h-3 flex-1" />
          </div>
        ))}
      </div>
      <div className="flex-1" />
    </div>
  );
}

function PageFallback() {
  return <div className="flex-1" />;
}

function PanelFallback() {
  return (
    <div className="flex flex-col gap-3 p-4">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-8 w-full" />
    </div>
  );
}
