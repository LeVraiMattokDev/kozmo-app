/**
 * Actions shared by menus, the command palette and keyboard shortcuts. They read the stores
 * when they run, so they never cause a component to re-render.
 */
import { createContext, useContext } from 'react';
import type { KozmoApi } from '../../shared/api';
import { isTurnFinished } from '../../shared/model';
import { asUserError } from '../lib/errors';
import type { KozmoStore } from '../store/store';
import { useUi, type ComputerTab } from '../store/ui';

export interface Actions {
  selectBot: (botId: string) => void;
  selectBotAt: (index: number) => void;
  stepBot: (delta: 1 | -1) => void;
  stepConversation: (delta: 1 | -1) => void;
  selectConversation: (conversationId: string) => void;
  newConversation: (botId?: string) => Promise<string | null>;
  newBot: () => void;
  editBot: (botId?: string) => void;
  openComputer: (tab?: ComputerTab) => void;
  toggleComputer: () => void;
  openConnections: () => void;
  openUsage: () => void;
  openSettings: () => void;
  stop: () => void;
  startComputer: (computerId: string) => Promise<void>;
  openExternal: (url: string) => void;
}

export function createActions(api: KozmoApi, store: KozmoStore): Actions {
  const ui = useUi.getState;
  const fail = (error: unknown): void => {
    ui().toastError(asUserError(error));
  };

  const selectBot = (botId: string): void => {
    ui().setView('chat');
    void store.getState().selectBot(botId);
  };

  const selectConversation = (conversationId: string): void => {
    ui().setView('chat');
    void store.getState().selectConversation(conversationId);
  };

  /** Bots with a conversation being created, so a double press makes one, not two. */
  const creating = new Set<string>();
  const newConversation = async (botId?: string): Promise<string | null> => {
    const target = botId ?? store.getState().selectedBotId;
    if (!target || creating.has(target)) return null;
    creating.add(target);
    try {
      const conversation = await api.invoke('conversations.create', { botId: target, title: null });
      ui().setView('chat');
      await store.getState().selectConversation(conversation.id);
      ui().focusComposer();
      return conversation.id;
    } catch (error) {
      fail(error);
      return null;
    } finally {
      creating.delete(target);
    }
  };

  return {
    selectBot,
    selectConversation,
    newConversation,
    selectBotAt(index) {
      const id = store.getState().botOrder[index];
      if (id) selectBot(id);
    },
    stepBot(delta) {
      const { botOrder, selectedBotId } = store.getState();
      if (botOrder.length === 0) return;
      const index = selectedBotId ? botOrder.indexOf(selectedBotId) : -1;
      const next = botOrder[(index + delta + botOrder.length) % botOrder.length];
      if (next) selectBot(next);
    },
    stepConversation(delta) {
      const s = store.getState();
      if (!s.selectedBotId) return;
      const list = s.conversationsByBot[s.selectedBotId] ?? [];
      if (list.length === 0) return;
      const index = s.selectedConversationId ? list.indexOf(s.selectedConversationId) : -1;
      const next = list[Math.min(list.length - 1, Math.max(0, index + delta))];
      if (next && next !== s.selectedConversationId) selectConversation(next);
    },
    newBot: () => ui().setEditor({ mode: 'create' }),
    editBot(botId) {
      const target = botId ?? store.getState().selectedBotId;
      if (target) ui().setEditor({ mode: 'edit', botId: target, tab: 'profile' });
    },
    openComputer: (tab) => ui().openComputer(tab),
    toggleComputer() {
      const { panelOpen, view } = ui();
      if (view !== 'chat') ui().openComputer();
      else ui().setPanelOpen(!panelOpen);
    },
    openConnections: () => ui().setView('connections'),
    openUsage: () => ui().setView('usage'),
    openSettings: () => ui().setView('settings'),
    stop() {
      const s = store.getState();
      const conversationId = s.selectedConversationId;
      if (!conversationId) return;
      const turn = s.latestTurn[conversationId];
      if (!turn || isTurnFinished(turn.state)) return;
      api.invoke('conversations.cancel', { conversationId }).catch(fail);
    },
    async startComputer(computerId) {
      try {
        await api.invoke('computers.start', { computerId });
      } catch (error) {
        fail(error);
      }
    },
    openExternal(url) {
      api.invoke('app.openExternal', { url }).catch(fail);
    },
  };
}

export const ActionsContext = createContext<Actions | null>(null);

export function useActions(): Actions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error('useActions must be used inside <ActionsContext.Provider>');
  return actions;
}
