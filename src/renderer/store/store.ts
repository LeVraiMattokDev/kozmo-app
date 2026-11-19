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
 */
import { createContext, useContext } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import type { EventPayload, KozmoApi } from '../../shared/api';
import { KozmoError, toUserError, type UserError } from '../../shared/errors';
import type {
  AppInfo,
  Approval,
  Bot,
  BotActivity,
  Computer,
  Connection,
  Conversation,
  FirstRunState,
  Item,
  ItemChange,
  ProviderInfo,
  Settings,
  Turn,
} from '../../shared/model';

/**
 * How many items are loaded when a conversation opens, and per "load earlier". Small enough that
 * opening a conversation stays inside the 50 ms budget until the transcript is virtualised.
 */
export const TRANSCRIPT_PAGE = 200;

export interface Transcript {
  /** Item ids in `seq` order. Changes only when items are added or the page grows. */
  itemIds: string[];
  items: Record<string, Item>;
  hasMore: boolean;
  loading: boolean;
}

export interface KozmoState {
  ready: boolean;
  appInfo: AppInfo | null;
  /** The last error from an action, shown once by the interface. */
  lastError: UserError | null;
  settings: Settings | null;
  firstRun: FirstRunState | null;
  providers: ProviderInfo[];
  connections: Record<string, Connection>;
  bots: Record<string, Bot>;
  botOrder: string[];
  activity: Record<string, BotActivity>;
  computers: Record<string, Computer>;
  conversations: Record<string, Conversation>;
  /** Conversation ids per bot, most recently updated first. */
  conversationsByBot: Record<string, string[]>;
  transcripts: Record<string, Transcript>;
  /** The most recent turn of each conversation. */
  latestTurn: Record<string, Turn>;
  approvals: Record<string, Approval>;
  selectedBotId: string | null;
  selectedConversationId: string | null;
}

export interface KozmoActions {
  init: () => Promise<void>;
  selectBot: (botId: string | null) => Promise<void>;
  selectConversation: (conversationId: string | null) => Promise<void>;
  loadEarlier: (conversationId: string) => Promise<void>;
  /** Runs an API call; on failure records `lastError` and resolves to `null`. */
  run: <T>(action: () => Promise<T>) => Promise<T | null>;
  clearError: () => void;
  dispose: () => void;
}

export type KozmoStore = StoreApi<KozmoState & KozmoActions>;

const initialState: KozmoState = {
  ready: false,
  appInfo: null,
  lastError: null,
  settings: null,
  firstRun: null,
  providers: [],
  connections: {},
  bots: {},
  botOrder: [],
  activity: {},
  computers: {},
  conversations: {},
  conversationsByBot: {},
  transcripts: {},
  latestTurn: {},
  approvals: {},
  selectedBotId: null,
  selectedConversationId: null,
};

function byId<T>(list: readonly T[], key: (value: T) => string): Record<string, T> {
  const result: Record<string, T> = {};
  for (const value of list) result[key(value)] = value;
  return result;
}

function sortConversationIds(
  ids: Iterable<string>,
  conversations: Record<string, Conversation>,
): string[] {
  return [...new Set(ids)]
    .filter((id) => conversations[id] && conversations[id].archivedAt === null)
    .sort((a, b) => (conversations[b]?.updatedAt ?? 0) - (conversations[a]?.updatedAt ?? 0));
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

export function createKozmoStore(api: KozmoApi): KozmoStore {
  const unsubscribers: (() => void)[] = [];

  const store = createStore<KozmoState & KozmoActions>()((set, get) => {
    const loadTranscript = async (conversationId: string): Promise<void> => {
      set((s) => ({
        transcripts: {
          ...s.transcripts,
          [conversationId]: {
            itemIds: [],
            items: {},
            hasMore: false,
            ...s.transcripts[conversationId],
            loading: true,
          },
        },
      }));
      // Items last, and stored in the same task as their response arrives: the response
      // contains every item event delivered before it, and later events apply on top.
      const turns = await api.invoke('conversations.turns', { conversationId });
      const page = await api.invoke('conversations.items', {
        conversationId,
        beforeSeq: null,
        limit: TRANSCRIPT_PAGE,
      });
      const loaded = turns.at(-1);
      set((s) => {
        const known = s.latestTurn[conversationId];
        const latest =
          known && loaded && known.startedAt >= loaded.startedAt ? known : (loaded ?? known);
        return {
          transcripts: {
            ...s.transcripts,
            [conversationId]: {
              itemIds: page.items.map((i) => i.id),
              items: byId(page.items, (i) => i.id),
              hasMore: page.hasMore,
              loading: false,
            },
          },
          latestTurn: latest ? { ...s.latestTurn, [conversationId]: latest } : s.latestTurn,
        };
      });
    };

    const run = async <T>(action: () => Promise<T>): Promise<T | null> => {
      try {
        return await action();
      } catch (error) {
        set({ lastError: error instanceof KozmoError ? error.toUserError() : toUserError(error) });
        return null;
      }
    };

    const handlers: { [E in keyof EventHandlers]: EventHandlers[E] } = {
      'item.upsert': ({ conversationId, changes }) => {
        const transcript = get().transcripts[conversationId];
        if (!transcript || transcript.loading) return;
        const next = applyItemChanges(transcript, changes);
        if (next === null) {
          void run(() => loadTranscript(conversationId));
          return;
        }
        set((s) => ({ transcripts: { ...s.transcripts, [conversationId]: next } }));
      },
      'turn.changed': ({ turn }) =>
        set((s) => ({ latestTurn: { ...s.latestTurn, [turn.conversationId]: turn } })),
      'conversation.changed': ({ conversation }) =>
        set((s) => {
          const conversations = { ...s.conversations, [conversation.id]: conversation };
          const known = s.conversationsByBot[conversation.botId];
          if (!known) return { conversations };
          return {
            conversations,
            conversationsByBot: {
              ...s.conversationsByBot,
              [conversation.botId]: sortConversationIds([...known, conversation.id], conversations),
            },
          };
        }),
      'conversation.removed': ({ conversationId, botId }) =>
        set((s) => {
          const { [conversationId]: _removed, ...conversations } = s.conversations;
          const { [conversationId]: _transcript, ...transcripts } = s.transcripts;
          return {
            conversations,
            transcripts,
            conversationsByBot: {
              ...s.conversationsByBot,
              [botId]: (s.conversationsByBot[botId] ?? []).filter((id) => id !== conversationId),
            },
            selectedConversationId:
              s.selectedConversationId === conversationId ? null : s.selectedConversationId,
          };
        }),
      'bot.changed': ({ bot }) =>
        set((s) => {
          const bots = { ...s.bots, [bot.id]: bot };
          const botOrder = Object.values(bots)
            .filter((b) => b.archivedAt === null)
            .sort((a, b) => a.createdAt - b.createdAt)
            .map((b) => b.id);
          return { bots, botOrder };
        }),
      'bot.removed': ({ botId }) =>
        set((s) => {
          const { [botId]: _removed, ...bots } = s.bots;
          return {
            bots,
            botOrder: s.botOrder.filter((id) => id !== botId),
            selectedBotId: s.selectedBotId === botId ? null : s.selectedBotId,
          };
        }),
      'bot.activity': ({ activity }) => {
        set((s) => ({ activity: { ...s.activity, [activity.botId]: activity } }));
        // Approvals are few; refresh the list whenever a bot starts or stops waiting.
        void run(async () => {
          const approvals = await api.invoke('approvals.list', {});
          set({ approvals: byId(approvals, (a) => a.id) });
        });
      },
      'computer.changed': ({ computer }) =>
        set((s) => ({ computers: { ...s.computers, [computer.id]: computer } })),
      'computer.removed': ({ computerId }) =>
        set((s) => {
          const { [computerId]: _removed, ...computers } = s.computers;
          return { computers };
        }),
      'connection.changed': ({ connection }) =>
        set((s) => ({ connections: { ...s.connections, [connection.providerId]: connection } })),
      'settings.changed': ({ settings }) => set({ settings }),
      'firstRun.changed': ({ state }) => set({ firstRun: state }),
    };

    return {
      ...initialState,
      run,
      clearError: () => set({ lastError: null }),

      async init() {
        const subscribe = <E extends keyof EventHandlers>(
          name: E,
          handler: EventHandlers[E],
        ): void => {
          unsubscribers.push(api.on(name, handler));
        };
        for (const name of Object.keys(handlers) as (keyof EventHandlers)[])
          subscribe(name, handlers[name]);
        const appInfo = await api.invoke('app.info', {});
        if (appInfo.startupError) {
          set({ appInfo, ready: true });
          return;
        }
        const [settings, firstRun, providers, connections, bots, activity, computers, approvals] =
          await Promise.all([
            api.invoke('settings.get', {}),
            api.invoke('firstRun.get', {}),
            api.invoke('providers.list', {}),
            api.invoke('connections.list', {}),
            api.invoke('bots.list', { includeArchived: false }),
            api.invoke('bots.activity', {}),
            api.invoke('computers.list', {}),
            api.invoke('approvals.list', {}),
          ]);
        set({
          appInfo,
          settings,
          firstRun,
          providers,
          connections: byId(connections, (c) => c.providerId),
          bots: byId(bots, (b) => b.id),
          botOrder: bots.map((b) => b.id),
          activity: byId(activity, (a) => a.botId),
          computers: byId(computers, (c) => c.id),
          approvals: byId(approvals, (a) => a.id),
          ready: true,
        });
      },

      async selectBot(botId) {
        set({ selectedBotId: botId, selectedConversationId: null });
        if (botId === null) return;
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
                conversations.map((c) => c.id),
                all,
              ),
            },
          };
        });
        const first = conversations[0];
        if (first && get().selectedBotId === botId) await get().selectConversation(first.id);
      },

      async selectConversation(conversationId) {
        set({ selectedConversationId: conversationId });
        if (conversationId === null) return;
        const existing = get().transcripts[conversationId];
        if (!existing || (!existing.loading && existing.itemIds.length === 0))
          await loadTranscript(conversationId);
      },

      async loadEarlier(conversationId) {
        const transcript = get().transcripts[conversationId];
        const firstId = transcript?.itemIds[0];
        const first = firstId === undefined ? undefined : transcript?.items[firstId];
        if (!transcript || !transcript.hasMore || !first) return;
        const page = await api.invoke('conversations.items', {
          conversationId,
          beforeSeq: first.seq,
          limit: TRANSCRIPT_PAGE,
        });
        set((s) => {
          const current = s.transcripts[conversationId];
          if (!current) return {};
          return {
            transcripts: {
              ...s.transcripts,
              [conversationId]: {
                ...current,
                itemIds: [...page.items.map((i) => i.id), ...current.itemIds],
                items: { ...byId(page.items, (i) => i.id), ...current.items },
                hasMore: page.hasMore,
              },
            },
          };
        });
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
      | 'bot.activity'
      | 'computer.changed'
      | 'computer.removed'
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
