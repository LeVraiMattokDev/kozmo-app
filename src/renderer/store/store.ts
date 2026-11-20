/**
 * The interface's state, fed by the core's typed events.
 *
 * Pattern: one vanilla Zustand store created around a `KozmoApi`. Components read it with
 * narrow selectors (`useKozmo((s) => s.bots[id])`) so a change re-renders only what reads it. A
 * streaming message changes one entry of `items`; only the component showing that item
 * re-renders, because the list itself reads `itemIds`, which does not change on appends.
 *
 * Event rules (see `src/shared/api.ts`): events for a conversation whose transcript is not
 * loaded are dropped (loading reads everything already delivered); an `append` for an unknown
 * item means the transcript is out of step, so it is reloaded.
 *
 * Speed: switching bot or conversation never waits for the core when the data is already
 * here. Conversation lists of every bot and the transcript of each bot's current conversation
 * are fetched in idle time after start, so the first switch is as fast as the next ones.
 */
import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import type { EventPayload, KozmoApi } from '../../shared/api';
import { KozmoError, toUserError, type UserError } from '../../shared/errors';
import {
  isTurnFinished,
  type AppInfo,
  type Approval,
  type Bot,
  type BotActivity,
  type Computer,
  type ComputerProgress,
  type Connection,
  type Conversation,
  type EngineStatus,
  type FirstRunState,
  type Item,
  type ItemChange,
  type ProviderInfo,
  type Routine,
  type Settings,
  type Turn,
} from '../../shared/model';
import {
  isBoolean,
  isRecordOf,
  isString,
  isStringArray,
  readPref,
  writePref,
} from '../lib/persist';

/** How many items are loaded when a conversation opens, and per "load earlier". */
export const TRANSCRIPT_PAGE = 200;
/**
 * Resolves right after the next frame has been produced, so work started then has a whole frame
 * to itself instead of landing just before a frame's deadline. Store updates render React
 * synchronously (external stores cannot be deferred), so a page of items applied at an arbitrary
 * moment while the person scrolls can make that frame late. Resolves at once where no frames
 * come (a hidden window, or no rendering at all).
 */
export function afterNextFrame(): Promise<void> {
  if (
    typeof requestAnimationFrame !== 'function' ||
    typeof document === 'undefined' ||
    document.visibilityState === 'hidden'
  )
    return Promise.resolve();
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

/** Loaded transcripts kept in memory besides the ones in use. */
const TRANSCRIPT_CACHE = 10;

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface Transcript {
  /** Item ids in `seq` order. Changes only when items are added or the page grows. */
  itemIds: string[];
  items: Record<string, Item>;
  hasMore: boolean;
  loading: boolean;
  loadingEarlier: boolean;
  error: UserError | null;
}

export interface ListState {
  status: LoadStatus;
  error: UserError | null;
}

export interface KozmoState {
  ready: boolean;
  appInfo: AppInfo | null;
  /** The last error from an action, shown once by the interface. */
  lastError: UserError | null;
  /** Increases with every new `lastError`, so the same error twice is shown twice. */
  errorSerial: number;
  settings: Settings | null;
  /** Every bot's routines, by routine id. */
  routines: Record<string, Routine>;
  firstRun: FirstRunState | null;
  engine: EngineStatus | null;
  /** True once an engine was found in this session, so losing it can be told from never having one. */
  engineSeen: boolean;
  providers: ProviderInfo[];
  connections: Record<string, Connection>;
  bots: Record<string, Bot>;
  /** Active bots in the person's order (their `position`, kept by the core). */
  botOrder: string[];
  activity: Record<string, BotActivity>;
  computers: Record<string, Computer>;
  /**
   * The latest preparation step of each computer being prepared, and every step seen in this
   * preparation (to tell a first preparation, which downloads the tools, from a quick one).
   * Removed when the preparation is done.
   */
  progress: Record<string, PreparationProgress>;
  conversations: Record<string, Conversation>;
  /** Active conversation ids per bot, most recently updated first. */
  conversationsByBot: Record<string, string[]>;
  conversationLists: Record<string, ListState>;
  /** Archived conversation ids per bot, once asked for. */
  archivedByBot: Record<string, string[]>;
  transcripts: Record<string, Transcript>;
  /** The most recent turn of each conversation. */
  latestTurn: Record<string, Turn>;
  approvals: Record<string, Approval>;
  /** Conversations with a reply the person has not seen. */
  unread: Record<string, boolean>;
  /** The conversation last open for each bot. */
  lastConversationByBot: Record<string, string>;
  selectedBotId: string | null;
  selectedConversationId: string | null;
}

export interface KozmoActions {
  init: () => Promise<void>;
  /** Fetches what switching will need, in idle time. */
  prefetch: () => void;
  selectBot: (botId: string | null) => Promise<void>;
  selectConversation: (conversationId: string | null) => Promise<void>;
  loadConversations: (botId: string) => Promise<void>;
  loadArchived: (botId: string) => Promise<void>;
  loadEarlier: (conversationId: string) => Promise<void>;
  reloadTranscript: (conversationId: string) => Promise<void>;
  /** Checks the engine again; `quiet` keeps the current status on screen while it looks. */
  refreshEngine: (options?: { quiet?: boolean }) => Promise<void>;
  reorderBot: (botId: string, toIndex: number) => void;
  /** Runs an API call; on failure records `lastError` and resolves to `null`. */
  run: <T>(action: () => Promise<T>) => Promise<T | null>;
  reportError: (error: unknown) => void;
  clearError: () => void;
  dispose: () => void;
}

export type KozmoStore = StoreApi<KozmoState & KozmoActions>;

export interface PreparationProgress {
  latest: ComputerProgress;
  /** Steps seen so far in this preparation, in order. */
  steps: ComputerProgress['step'][];
  /** True when this preparation downloads the base system or installs the tools. */
  downloads: boolean;
}

/** Folds one `computer.progress` event into what is known about the preparation. */
export function applyProgress(
  previous: PreparationProgress | undefined,
  progress: ComputerProgress,
): PreparationProgress | null {
  if (progress.done) return null;
  const steps = previous?.steps.includes(progress.step)
    ? previous.steps
    : [...(previous?.steps ?? []), progress.step];
  const downloads =
    (previous?.downloads ?? false) ||
    progress.step === 'image' ||
    (progress.step === 'tools' && progress.fraction !== null && progress.fraction < 1);
  return { latest: progress, steps, downloads };
}

const checkingEngine: EngineStatus = {
  state: 'checking',
  name: null,
  version: null,
  endpoint: null,
  installHint: null,
  error: null,
  kind: null,
  rootless: null,
  attempts: [],
  checkedAt: null,
};

const emptyTranscript: Transcript = {
  itemIds: [],
  items: {},
  hasMore: false,
  loading: false,
  loadingEarlier: false,
  error: null,
};

function initialState(): KozmoState {
  return {
    ready: false,
    appInfo: null,
    lastError: null,
    errorSerial: 0,
    settings: null,
    routines: {},
    firstRun: null,
    engine: null,
    engineSeen: false,
    providers: [],
    connections: {},
    bots: {},
    botOrder: [],
    activity: {},
    computers: {},
    progress: {},
    conversations: {},
    conversationsByBot: {},
    conversationLists: {},
    archivedByBot: {},
    transcripts: {},
    latestTurn: {},
    approvals: {},
    unread: readPref('unread', {}, isRecordOf(isBoolean)),
    lastConversationByBot: readPref('lastConversation', {}, isRecordOf(isString)),
    selectedBotId: null,
    selectedConversationId: null,
  };
}

function byId<T>(list: readonly T[], key: (value: T) => string): Record<string, T> {
  const result: Record<string, T> = {};
  for (const value of list) result[key(value)] = value;
  return result;
}

function sortConversationIds(
  ids: Iterable<string>,
  conversations: Record<string, Conversation>,
  archived = false,
): string[] {
  return [...new Set(ids)]
    .filter((id) => {
      const c = conversations[id];
      return c !== undefined && (c.archivedAt !== null) === archived;
    })
    .sort((a, b) => (conversations[b]?.updatedAt ?? 0) - (conversations[a]?.updatedAt ?? 0));
}

/**
 * True when a bot cannot answer for lack of a connection: its provider's sign-in is missing and
 * it has no way around it (free models, or the agent's own sign-in on this machine).
 */
export function botLacksConnection(s: KozmoState, botId: string): boolean {
  const bot = s.bots[botId];
  const connection = bot ? s.connections[bot.providerId] : undefined;
  if (!bot || !connection || connection.state === 'connected' || connection.state === 'checking')
    return false;
  if (connection.state === 'error') return true;
  const provider = s.providers.find((p) => p.id === bot.providerId);
  const kind = s.computers[bot.computerId]?.kind ?? 'container';
  return kind === 'container' && !(provider?.worksWithoutSignIn ?? false);
}

/** Active bots, in the person's order (`position`), then oldest first. */
export function orderBots(bots: Record<string, Bot>): string[] {
  return Object.values(bots)
    .filter((b) => b.archivedAt === null)
    .sort((a, b) => a.position - b.position || a.createdAt - b.createdAt)
    .map((b) => b.id);
}

/** Applies `item.upsert` changes to a transcript. Returns `null` when it must be reloaded. */
export function applyItemChanges(
  transcript: Transcript,
  changes: readonly ItemChange[],
): Transcript | null {
  let itemIds = transcript.itemIds;
  const items = { ...transcript.items };
  for (const change of changes) {
    if (change.op === 'append') {
      const item = items[change.itemId];
      if (!item || (item.type !== 'bot-message' && item.type !== 'thought')) return null;
      items[change.itemId] = { ...item, text: item.text + change.text };
      continue;
    }
    const { item } = change;
    if (!(item.id in items)) {
      if (itemIds === transcript.itemIds) itemIds = [...itemIds];
      const lastId = itemIds[itemIds.length - 1];
      const last = lastId === undefined ? undefined : items[lastId];
      if (!last || last.seq < item.seq) {
        itemIds.push(item.id);
      } else {
        const index = itemIds.findIndex((id) => (items[id]?.seq ?? 0) > item.seq);
        itemIds.splice(index === -1 ? itemIds.length : index, 0, item.id);
      }
    }
    items[item.id] = item;
  }
  return { ...transcript, itemIds, items };
}

/** Called when a transcript has loaded, so the interface can prepare it in idle time. */
export const transcriptLoadedListeners = new Set<(transcript: Transcript) => void>();

const idle = (callback: () => void): void => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(callback, { timeout: 500 });
  else setTimeout(callback, 16);
};

export function createKozmoStore(api: KozmoApi): KozmoStore {
  const unsubscribers: (() => void)[] = [];
  /** Recently used transcripts, most recent last. */
  const recent: string[] = [];
  const inflight = new Map<string, Promise<void>>();

  const store = createStore<KozmoState & KozmoActions>()((set, get) => {
    const touch = (conversationId: string): void => {
      const index = recent.indexOf(conversationId);
      if (index !== -1) recent.splice(index, 1);
      recent.push(conversationId);
    };

    /** Drops transcripts nobody looks at, keeping running ones and the recent few. */
    const evict = (): void => {
      const s = get();
      const loaded = Object.keys(s.transcripts);
      if (loaded.length <= TRANSCRIPT_CACHE) return;
      const keep = new Set(recent.slice(-TRANSCRIPT_CACHE));
      if (s.selectedConversationId) keep.add(s.selectedConversationId);
      for (const a of Object.values(s.activity)) if (a.conversationId) keep.add(a.conversationId);
      for (const id of Object.values(s.lastConversationByBot)) keep.add(id);
      const drop = loaded.filter((id) => !keep.has(id));
      if (drop.length === 0) return;
      set((state) => {
        const dropped = new Set(drop);
        return {
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).filter(([id]) => !dropped.has(id)),
          ),
        };
      });
      for (const id of drop) {
        const index = recent.indexOf(id);
        if (index !== -1) recent.splice(index, 1);
      }
    };

    const loadTranscript = (conversationId: string): Promise<void> => {
      const existing = inflight.get(conversationId);
      if (existing) return existing;
      const promise = (async () => {
        set((s) => ({
          transcripts: {
            ...s.transcripts,
            [conversationId]: {
              ...emptyTranscript,
              ...s.transcripts[conversationId],
              loading: true,
              error: null,
            },
          },
        }));
        try {
          const turnsRequest = api.invoke('conversations.turns', { conversationId });
          // Items are stored in the same task as their response arrives: the response contains
          // every item event delivered before it, and later events apply on top.
          const page = await api.invoke('conversations.items', {
            conversationId,
            beforeSeq: null,
            limit: TRANSCRIPT_PAGE,
          });
          set((s) => ({
            transcripts: {
              ...s.transcripts,
              [conversationId]: {
                ...emptyTranscript,
                itemIds: page.items.map((i) => i.id),
                items: byId(page.items, (i) => i.id),
                hasMore: page.hasMore,
              },
            },
          }));
          const loadedTranscript = get().transcripts[conversationId];
          if (loadedTranscript)
            for (const listener of transcriptLoadedListeners) listener(loadedTranscript);
          const turns = await turnsRequest;
          const loaded = turns.at(-1);
          if (loaded) {
            set((s) => {
              const known = s.latestTurn[conversationId];
              const latest = known && known.startedAt >= loaded.startedAt ? known : loaded;
              return latest === known
                ? {}
                : { latestTurn: { ...s.latestTurn, [conversationId]: latest } };
            });
          }
        } catch (error) {
          set((s) => ({
            transcripts: {
              ...s.transcripts,
              [conversationId]: {
                ...emptyTranscript,
                ...s.transcripts[conversationId],
                loading: false,
                error: toUserError(error),
              },
            },
          }));
        } finally {
          inflight.delete(conversationId);
        }
        touch(conversationId);
        evict();
      })();
      inflight.set(conversationId, promise);
      return promise;
    };

    const ensureTranscript = (conversationId: string): Promise<void> => {
      const existing = get().transcripts[conversationId];
      touch(conversationId);
      if (existing && !existing.error) return inflight.get(conversationId) ?? Promise.resolve();
      return loadTranscript(conversationId);
    };

    const listRequests = new Map<string, Promise<void>>();
    const loadConversations = (botId: string): Promise<void> => {
      const existing = listRequests.get(botId);
      if (existing) return existing;
      const promise = (async () => {
        set((s) => ({
          conversationLists: {
            ...s.conversationLists,
            [botId]: { status: 'loading', error: null },
          },
        }));
        try {
          const conversations = await api.invoke('conversations.list', {
            botId,
            includeArchived: false,
          });
          set((s) => {
            const all = { ...s.conversations, ...byId(conversations, (c) => c.id) };
            return {
              conversations: all,
              conversationsByBot: {
                ...s.conversationsByBot,
                [botId]: sortConversationIds(
                  [...conversations.map((c) => c.id), ...(s.conversationsByBot[botId] ?? [])],
                  all,
                ),
              },
              conversationLists: {
                ...s.conversationLists,
                [botId]: { status: 'ready', error: null },
              },
            };
          });
        } catch (error) {
          set((s) => ({
            conversationLists: {
              ...s.conversationLists,
              [botId]: { status: 'error', error: toUserError(error) },
            },
          }));
        } finally {
          listRequests.delete(botId);
        }
      })();
      listRequests.set(botId, promise);
      return promise;
    };

    const run = async <T>(action: () => Promise<T>): Promise<T | null> => {
      try {
        return await action();
      } catch (error) {
        get().reportError(error);
        return null;
      }
    };

    const setLastConversation = (botId: string, conversationId: string): void => {
      if (get().lastConversationByBot[botId] === conversationId) return;
      set((s) => ({
        lastConversationByBot: { ...s.lastConversationByBot, [botId]: conversationId },
      }));
      writePref('lastConversation', get().lastConversationByBot);
    };

    const markRead = (conversationId: string): void => {
      if (!get().unread[conversationId]) return;
      set((s) => {
        const { [conversationId]: _seen, ...unread } = s.unread;
        return { unread };
      });
      writePref('unread', get().unread);
    };

    const refreshApprovals = (): void => {
      void run(async () => {
        const approvals = await api.invoke('approvals.list', {});
        set({ approvals: byId(approvals, (a) => a.id) });
      });
    };

    const setEngine = (engine: EngineStatus): void =>
      set((s) => ({ engine, engineSeen: s.engineSeen || engine.state === 'found' }));

    const handlers: { [E in keyof EventHandlers]: EventHandlers[E] } = {
      'item.upsert': ({ conversationId, changes }) => {
        const transcript = get().transcripts[conversationId];
        if (!transcript || transcript.loading) return;
        const next = applyItemChanges(transcript, changes);
        if (next === null) {
          void loadTranscript(conversationId);
          return;
        }
        set((s) => ({ transcripts: { ...s.transcripts, [conversationId]: next } }));
      },
      'turn.changed': ({ turn }) => {
        set((s) => ({ latestTurn: { ...s.latestTurn, [turn.conversationId]: turn } }));
        const s = get();
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (
          isTurnFinished(turn.state) &&
          (turn.conversationId !== s.selectedConversationId || hidden)
        ) {
          set((state) => ({ unread: { ...state.unread, [turn.conversationId]: true } }));
          writePref('unread', get().unread);
        }
      },
      'conversation.changed': ({ conversation }) =>
        set((s) => {
          const conversations = { ...s.conversations, [conversation.id]: conversation };
          const result: Partial<KozmoState> = { conversations };
          const known = s.conversationsByBot[conversation.botId];
          if (known) {
            result.conversationsByBot = {
              ...s.conversationsByBot,
              [conversation.botId]: sortConversationIds([...known, conversation.id], conversations),
            };
          } else if (s.conversationLists[conversation.botId]?.status !== 'loading') {
            result.conversationsByBot = {
              ...s.conversationsByBot,
              [conversation.botId]: sortConversationIds([conversation.id], conversations),
            };
          }
          const archived = s.archivedByBot[conversation.botId];
          if (archived) {
            result.archivedByBot = {
              ...s.archivedByBot,
              [conversation.botId]: sortConversationIds(
                [...archived, conversation.id],
                conversations,
                true,
              ),
            };
          }
          return result;
        }),
      'conversation.removed': ({ conversationId, botId }) =>
        set((s) => {
          const { [conversationId]: _removed, ...conversations } = s.conversations;
          const { [conversationId]: _transcript, ...transcripts } = s.transcripts;
          const lastConversationByBot =
            s.lastConversationByBot[botId] === conversationId
              ? Object.fromEntries(
                  Object.entries(s.lastConversationByBot).filter(([key]) => key !== botId),
                )
              : s.lastConversationByBot;
          const remaining = (s.conversationsByBot[botId] ?? []).filter(
            (id) => id !== conversationId,
          );
          const wasSelected = s.selectedConversationId === conversationId;
          return {
            conversations,
            transcripts,
            lastConversationByBot,
            conversationsByBot: { ...s.conversationsByBot, [botId]: remaining },
            archivedByBot: s.archivedByBot[botId]
              ? {
                  ...s.archivedByBot,
                  [botId]: (s.archivedByBot[botId] ?? []).filter((id) => id !== conversationId),
                }
              : s.archivedByBot,
            selectedConversationId: wasSelected
              ? s.selectedBotId === botId
                ? (remaining[0] ?? null)
                : null
              : s.selectedConversationId,
          };
        }),
      'bot.changed': ({ bot }) =>
        set((s) => {
          const bots = { ...s.bots, [bot.id]: bot };
          const botOrder = orderBots(bots);
          const leaving = bot.archivedAt !== null && s.selectedBotId === bot.id;
          return {
            bots,
            botOrder,
            ...(leaving ? { selectedBotId: null, selectedConversationId: null } : {}),
          };
        }),
      'routine.changed': ({ routine }) =>
        set((s) => ({ routines: { ...s.routines, [routine.id]: routine } })),
      'routine.removed': ({ routineId }) =>
        set((s) => {
          const { [routineId]: _removed, ...routines } = s.routines;
          return { routines };
        }),
      'bot.removed': ({ botId }) =>
        set((s) => {
          const { [botId]: _removed, ...bots } = s.bots;
          return {
            routines: Object.fromEntries(
              Object.entries(s.routines).filter(([, r]) => r.botId !== botId),
            ),
            bots,
            botOrder: s.botOrder.filter((id) => id !== botId),
            ...(s.selectedBotId === botId
              ? { selectedBotId: null, selectedConversationId: null }
              : {}),
          };
        }),
      'bot.activity': ({ activity }) => {
        set((s) => ({ activity: { ...s.activity, [activity.botId]: activity } }));
        // Keep the transcript of a working conversation loaded, so its activity is live.
        if (activity.conversationId && !get().transcripts[activity.conversationId])
          void loadTranscript(activity.conversationId);
        // Approvals are few; refresh the list whenever a bot starts or stops waiting.
        refreshApprovals();
      },
      'computer.changed': ({ computer }) =>
        set((s) => {
          const computers = { ...s.computers, [computer.id]: computer };
          // A preparation that ended without its last progress event (an error) is over.
          const preparing = computer.state === 'creating' || computer.state === 'starting';
          if (preparing || !(computer.id in s.progress)) return { computers };
          const { [computer.id]: _over, ...progress } = s.progress;
          return { computers, progress };
        }),
      'computer.removed': ({ computerId }) =>
        set((s) => {
          const { [computerId]: _removed, ...computers } = s.computers;
          const { [computerId]: _progress, ...progress } = s.progress;
          return { computers, progress };
        }),
      'computer.progress': ({ progress }) =>
        set((s) => {
          const next = applyProgress(s.progress[progress.computerId], progress);
          if (next) return { progress: { ...s.progress, [progress.computerId]: next } };
          if (!(progress.computerId in s.progress)) return {};
          const { [progress.computerId]: _done, ...rest } = s.progress;
          return { progress: rest };
        }),
      'engine.changed': ({ status }) => setEngine(status),
      'connection.changed': ({ connection }) =>
        set((s) => ({ connections: { ...s.connections, [connection.providerId]: connection } })),
      'settings.changed': ({ settings }) => set({ settings }),
      'firstRun.changed': ({ state }) => set({ firstRun: state }),
    };

    return {
      ...initialState(),
      run,
      reportError: (error) =>
        set((s) => ({
          lastError: error instanceof KozmoError ? error.toUserError() : toUserError(error),
          errorSerial: s.errorSerial + 1,
        })),
      clearError: () => set({ lastError: null }),

      async init() {
        for (const name of Object.keys(handlers) as (keyof EventHandlers)[]) {
          unsubscribers.push(api.on(name, handlers[name] as never));
        }
        // A reply that ended while the window was hidden is read once the person is back on it.
        if (typeof document !== 'undefined') {
          const onVisible = (): void => {
            const selected = get().selectedConversationId;
            if (document.visibilityState === 'visible' && selected) markRead(selected);
          };
          document.addEventListener('visibilitychange', onVisible);
          unsubscribers.push(() => document.removeEventListener('visibilitychange', onVisible));
        }
        const appInfo = await api.invoke('app.info', {});
        if (appInfo.startupError) {
          set({ appInfo, ready: true });
          return;
        }
        const [
          settings,
          firstRun,
          providers,
          connections,
          bots,
          activity,
          computers,
          approvals,
          routines,
        ] = await Promise.all([
          api.invoke('settings.get', {}),
          api.invoke('firstRun.get', {}),
          api.invoke('providers.list', {}),
          api.invoke('connections.list', {}),
          api.invoke('bots.list', { includeArchived: false }),
          api.invoke('bots.activity', {}),
          api.invoke('computers.list', {}),
          api.invoke('approvals.list', {}),
          api.invoke('routines.list', { botId: null }),
        ]);
        const botMap = byId(bots, (b) => b.id);
        set({
          appInfo,
          settings,
          firstRun,
          providers,
          connections: byId(connections, (c) => c.providerId),
          bots: botMap,
          botOrder: orderBots(botMap),
          activity: byId(activity, (a) => a.botId),
          computers: byId(computers, (c) => c.id),
          approvals: byId(approvals, (a) => a.id),
          routines: byId(routines, (r) => r.id),
          ready: true,
        });
        void get().refreshEngine();
        // An earlier version kept the order on this machine only: hand it to the core once.
        const kept = readPref('botOrder', [], isStringArray).filter((id) => botMap[id]);
        if (kept.length > 0) {
          writePref('botOrder', []);
          const rest = get().botOrder.filter((id) => !kept.includes(id));
          void run(() => api.invoke('bots.reorder', { botIds: [...kept, ...rest] }));
        }
      },

      prefetch() {
        const { botOrder } = get();
        void Promise.all(botOrder.map((botId) => loadConversations(botId))).then(() => {
          // The transcript each bot would open with, one per idle period, nearest bots first.
          const queue = botOrder.slice(0, 8);
          const next = (): void => {
            const botId = queue.shift();
            if (botId === undefined) return;
            const s = get();
            const conversationId =
              s.lastConversationByBot[botId] ?? s.conversationsByBot[botId]?.[0];
            if (conversationId && s.conversations[conversationId] && !s.transcripts[conversationId])
              void loadTranscript(conversationId).then(() => idle(next));
            else idle(next);
          };
          idle(next);
        });
      },

      async selectBot(botId) {
        const s = get();
        if (botId === null) {
          set({ selectedBotId: null, selectedConversationId: null });
          return;
        }
        const remembered = s.lastConversationByBot[botId];
        const list = s.conversationsByBot[botId];
        const conversationId =
          remembered && s.conversations[remembered] ? remembered : (list?.[0] ?? null);
        set({ selectedBotId: botId, selectedConversationId: conversationId });
        if (conversationId) {
          markRead(conversationId);
          void ensureTranscript(conversationId);
        }
        if (!list || s.conversationLists[botId]?.status === 'error') {
          await loadConversations(botId);
          const after = get();
          if (after.selectedBotId === botId && after.selectedConversationId === null) {
            const first = after.conversationsByBot[botId]?.[0];
            if (first) await get().selectConversation(first);
          }
        }
      },

      async selectConversation(conversationId) {
        if (conversationId === null) {
          set({ selectedConversationId: null });
          return;
        }
        const conversation = get().conversations[conversationId];
        set({
          selectedConversationId: conversationId,
          ...(conversation ? { selectedBotId: conversation.botId } : {}),
        });
        if (conversation) setLastConversation(conversation.botId, conversationId);
        markRead(conversationId);
        await ensureTranscript(conversationId);
      },

      loadConversations,

      async loadArchived(botId) {
        const conversations = await api.invoke('conversations.list', {
          botId,
          includeArchived: true,
        });
        set((s) => {
          const all = { ...s.conversations, ...byId(conversations, (c) => c.id) };
          return {
            conversations: all,
            archivedByBot: {
              ...s.archivedByBot,
              [botId]: sortConversationIds(
                conversations.map((c) => c.id),
                all,
                true,
              ),
            },
          };
        });
      },

      async loadEarlier(conversationId) {
        const transcript = get().transcripts[conversationId];
        const firstId = transcript?.itemIds[0];
        const first = firstId === undefined ? undefined : transcript?.items[firstId];
        if (!transcript || !transcript.hasMore || !first || transcript.loadingEarlier) return;
        set((s) => {
          const current = s.transcripts[conversationId];
          return current
            ? {
                transcripts: {
                  ...s.transcripts,
                  [conversationId]: { ...current, loadingEarlier: true },
                },
              }
            : {};
        });
        try {
          const page = await api.invoke('conversations.items', {
            conversationId,
            beforeSeq: first.seq,
            limit: TRANSCRIPT_PAGE,
          });
          // Earlier pages arrive while the person scrolls: apply them at the start of a frame.
          await afterNextFrame();
          set((s) => {
            const current = s.transcripts[conversationId];
            if (!current) return {};
            const fresh = page.items.filter((i) => !(i.id in current.items));
            return {
              transcripts: {
                ...s.transcripts,
                [conversationId]: {
                  ...current,
                  itemIds: [...fresh.map((i) => i.id), ...current.itemIds],
                  items: { ...byId(fresh, (i) => i.id), ...current.items },
                  hasMore: page.hasMore,
                  loadingEarlier: false,
                },
              },
            };
          });
        } catch (error) {
          set((s) => {
            const current = s.transcripts[conversationId];
            return current
              ? {
                  transcripts: {
                    ...s.transcripts,
                    [conversationId]: { ...current, loadingEarlier: false },
                  },
                }
              : {};
          });
          throw error;
        }
      },

      reloadTranscript: (conversationId) => loadTranscript(conversationId),

      async refreshEngine(options) {
        if (!options?.quiet)
          set((s) => ({
            engine: s.engine ? { ...s.engine, state: 'checking' } : checkingEngine,
          }));
        try {
          setEngine(await api.invoke('computers.engine', {}));
        } catch (error) {
          setEngine({ ...checkingEngine, state: 'error', error: toUserError(error) });
        }
      },

      reorderBot(botId, toIndex) {
        const order = [...get().botOrder];
        const from = order.indexOf(botId);
        if (from === -1) return;
        order.splice(from, 1);
        order.splice(Math.max(0, Math.min(order.length, toIndex)), 0, botId);
        // Shown at once; the core stores it and confirms with `bot.changed` events.
        set((s) => {
          const bots = { ...s.bots };
          order.forEach((id, position) => {
            const bot = bots[id];
            if (bot && bot.position !== position) bots[id] = { ...bot, position };
          });
          return { bots, botOrder: orderBots(bots) };
        });
        void run(() => api.invoke('bots.reorder', { botIds: order }));
      },

      dispose() {
        for (const off of unsubscribers.splice(0)) off();
      },
    };
  });
  return store;
}

type EventHandlers = {
  [
    E in
      | 'item.upsert'
      | 'turn.changed'
      | 'conversation.changed'
      | 'conversation.removed'
      | 'bot.changed'
      | 'bot.removed'
      | 'routine.changed'
      | 'routine.removed'
      | 'bot.activity'
      | 'computer.changed'
      | 'computer.removed'
      | 'computer.progress'
      | 'engine.changed'
      | 'connection.changed'
      | 'settings.changed'
      | 'firstRun.changed'
  ]: (payload: EventPayload<E>) => void;
};

// --- React bindings ----------------------------------------------------------------------------

export const StoreContext = createContext<KozmoStore | null>(null);
export const ApiContext = createContext<KozmoApi | null>(null);

export function useKozmoStore(): KozmoStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useKozmo must be used inside <StoreContext.Provider>');
  return store;
}

/** Reads the store with a selector. Return primitives or stable references from selectors. */
export function useKozmo<T>(selector: (state: KozmoState & KozmoActions) => T): T {
  return useStore(useKozmoStore(), selector);
}

export function useApi(): KozmoApi {
  const api = useContext(ApiContext);
  if (!api) throw new Error('useApi must be used inside <ApiContext.Provider>');
  return api;
}

export const EMPTY_IDS: readonly string[] = Object.freeze([]);
