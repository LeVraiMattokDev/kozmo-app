/**
 * Interface state that is not the core's: which page is open, panel sizes, dialogs, toasts,
 * drafts and queued messages. Layout preferences are remembered on this machine.
 */
import { create } from 'zustand';
import type { UserError } from '../../shared/errors';
import { isBoolean, isNumber, isRecordOf, isString, readPref, writePref } from '../lib/persist';

export type MainView = 'chat' | 'connections' | 'usage' | 'settings';
export type ComputerTab = 'activity' | 'screen' | 'terminal' | 'files' | 'shared';
export type EditorTab = 'profile' | 'agent' | 'routines' | 'memory' | 'danger';

export type EditorState =
  { mode: 'closed' } | { mode: 'create' } | { mode: 'edit'; botId: string; tab: EditorTab };

export interface Toast {
  id: number;
  tone: 'info' | 'success' | 'error';
  title: string;
  message?: string;
  action?: { label: string; run: () => void };
}

export interface QueuedMessage {
  id: number;
  text: string;
  queuedAt: number;
  /** Set when sending it failed: it waits for the person to send it again. */
  failed?: boolean;
}

const isTab = (value: unknown): value is ComputerTab =>
  value === 'activity' || value === 'terminal' || value === 'files' || value === 'shared';

export const RAIL = { min: 200, max: 340, default: 248, collapsed: 64 } as const;
export const PANEL = { min: 320, max: 720, default: 420 } as const;

interface UiState {
  view: MainView;
  railWidth: number;
  railCollapsed: boolean;
  panelOpen: boolean;
  panelWidth: number;
  panelTab: ComputerTab;
  /** The computer's screen takes the whole window. */
  screenFull: boolean;
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  conversationsOpen: boolean;
  editor: EditorState;
  /** Set while the first-run flow is dismissed for this session. */
  firstRunDismissed: boolean;
  toasts: Toast[];
  /** Messages waiting for the bot to finish, per conversation. */
  queues: Record<string, QueuedMessage[]>;
  /** Bumped to ask the active composer to take focus. */
  composerFocus: number;
  /** Bumped to ask the active transcript to scroll to its pending approval. */
  approvalFocus: number;
  /** Bumped when the person sends a message, so the active transcript goes to its end. */
  followLatest: number;

  setView: (view: MainView) => void;
  setRailWidth: (width: number) => void;
  setRailCollapsed: (collapsed: boolean) => void;
  setPanelOpen: (open: boolean) => void;
  setPanelWidth: (width: number) => void;
  setPanelTab: (tab: ComputerTab) => void;
  setScreenFull: (full: boolean) => void;
  openComputer: (tab?: ComputerTab) => void;
  setPaletteOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setConversationsOpen: (open: boolean) => void;
  setEditor: (editor: EditorState) => void;
  dismissFirstRun: () => void;
  toast: (toast: Omit<Toast, 'id'>) => void;
  toastError: (error: UserError, title?: string, action?: Toast['action']) => void;
  dismissToast: (id: number) => void;
  enqueue: (conversationId: string, text: string) => void;
  dequeue: (conversationId: string, id: number) => QueuedMessage | null;
  /** Puts back, first in line and paused, a message that could not be sent. */
  requeueFailed: (conversationId: string, message: QueuedMessage) => void;
  focusComposer: () => void;
  focusApproval: () => void;
  showLatest: () => void;
}

let toastId = 0;
let queueId = 0;

export const useUi = create<UiState>()((set, get) => ({
  view: 'chat',
  railWidth: readPref('railWidth', RAIL.default, isNumber),
  railCollapsed: readPref('railCollapsed', false, isBoolean),
  panelOpen: readPref('panelOpen', false, isBoolean),
  panelWidth: readPref('panelWidth', PANEL.default, isNumber),
  panelTab: readPref('panelTab', 'activity', isTab),
  screenFull: false,
  paletteOpen: false,
  shortcutsOpen: false,
  conversationsOpen: false,
  editor: { mode: 'closed' },
  firstRunDismissed: false,
  toasts: [],
  queues: {},
  composerFocus: 0,
  approvalFocus: 0,
  followLatest: 0,

  setView: (view) => set({ view }),
  setRailWidth: (width) => {
    const railWidth = Math.round(Math.min(RAIL.max, Math.max(RAIL.min, width)));
    set({ railWidth });
    writePref('railWidth', railWidth);
  },
  setRailCollapsed: (railCollapsed) => {
    set({ railCollapsed });
    writePref('railCollapsed', railCollapsed);
  },
  setPanelOpen: (panelOpen) => {
    set({ panelOpen });
    writePref('panelOpen', panelOpen);
  },
  setPanelWidth: (width) => {
    const panelWidth = Math.round(Math.min(PANEL.max, Math.max(PANEL.min, width)));
    set({ panelWidth });
    writePref('panelWidth', panelWidth);
  },
  setScreenFull: (screenFull) => set({ screenFull }),
  setPanelTab: (panelTab) => {
    set({ panelTab });
    writePref('panelTab', panelTab);
  },
  openComputer: (tab) => {
    set({ panelOpen: true, view: 'chat', ...(tab ? { panelTab: tab } : {}) });
    writePref('panelOpen', true);
    if (tab) writePref('panelTab', tab);
  },
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setConversationsOpen: (conversationsOpen) => set({ conversationsOpen }),
  setEditor: (editor) => set({ editor }),
  dismissFirstRun: () => set({ firstRunDismissed: true }),
  toast: (toast) => {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...toast, id }] }));
  },
  toastError: (error, title, action) =>
    get().toast({
      tone: 'error',
      title: title ?? error.message,
      ...(title ? { message: error.message } : {}),
      ...(action ? { action } : {}),
    }),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  enqueue: (conversationId, text) =>
    set((s) => ({
      queues: {
        ...s.queues,
        [conversationId]: [
          ...(s.queues[conversationId] ?? []),
          { id: ++queueId, text, queuedAt: Date.now() },
        ],
      },
    })),
  dequeue: (conversationId, id) => {
    const queue = get().queues[conversationId] ?? [];
    const found = queue.find((m) => m.id === id) ?? null;
    if (found)
      set((s) => ({
        queues: { ...s.queues, [conversationId]: queue.filter((m) => m.id !== id) },
      }));
    return found;
  },
  requeueFailed: (conversationId, message) =>
    set((s) => ({
      queues: {
        ...s.queues,
        [conversationId]: [{ ...message, failed: true }, ...(s.queues[conversationId] ?? [])],
      },
    })),
  focusComposer: () => set((s) => ({ composerFocus: s.composerFocus + 1 })),
  focusApproval: () => set((s) => ({ approvalFocus: s.approvalFocus + 1 })),
  showLatest: () => set((s) => ({ followLatest: s.followLatest + 1 })),
}));

// --- Drafts: kept per conversation, outside React so typing never re-renders anything ------

const drafts = new Map<string, string>(
  Object.entries(readPref('drafts', {}, isRecordOf(isString))),
);

export function getDraft(key: string): string {
  return drafts.get(key) ?? '';
}

export function setDraft(key: string, text: string): void {
  if (text) drafts.set(key, text);
  else drafts.delete(key);
  writePref('drafts', Object.fromEntries(drafts));
}
