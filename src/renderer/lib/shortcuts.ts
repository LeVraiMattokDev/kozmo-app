/**
 * The keyboard map. One list drives the global handler, the shortcut hints in menus and the
 * palette, and the "Keyboard shortcuts" dialog, so they never disagree.
 *
 * Combos are written with `Mod` for Cmd on macOS and Ctrl elsewhere, for example `Mod+Shift+N`.
 */

export const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent || '');

export type ShortcutId =
  | 'palette'
  | 'newConversation'
  | 'newBot'
  | 'conversations'
  | 'previousConversation'
  | 'nextConversation'
  | 'previousBot'
  | 'nextBot'
  | 'bot1'
  | 'toggleComputer'
  | 'openTerminal'
  | 'openFiles'
  | 'toggleRail'
  | 'settings'
  | 'focusComposer'
  | 'stop'
  | 'jumpToApproval'
  | 'shortcuts'
  | 'editBot';

export interface Shortcut {
  id: ShortcutId;
  combo: string;
  label: string;
  group: 'General' | 'Bots and conversations' | 'Computer' | 'Conversation';
  /** Shown in the dialog instead of the combo, for ranges such as Mod+1…9. */
  display?: string;
}

export const shortcuts: readonly Shortcut[] = [
  { id: 'palette', combo: 'Mod+K', label: 'Search and run anything', group: 'General' },
  { id: 'shortcuts', combo: 'Mod+/', label: 'Keyboard shortcuts', group: 'General' },
  { id: 'settings', combo: 'Mod+,', label: 'Settings', group: 'General' },
  { id: 'toggleRail', combo: 'Mod+B', label: 'Show or hide the team', group: 'General' },
  {
    id: 'newConversation',
    combo: 'Mod+N',
    label: 'New conversation',
    group: 'Bots and conversations',
  },
  { id: 'newBot', combo: 'Mod+Shift+N', label: 'New bot', group: 'Bots and conversations' },
  { id: 'editBot', combo: 'Mod+Shift+E', label: 'Edit bot', group: 'Bots and conversations' },
  {
    id: 'conversations',
    combo: 'Mod+E',
    label: 'Conversations of this bot',
    group: 'Bots and conversations',
  },
  {
    id: 'previousConversation',
    combo: 'Mod+[',
    label: 'Previous conversation',
    group: 'Bots and conversations',
  },
  {
    id: 'nextConversation',
    combo: 'Mod+]',
    label: 'Next conversation',
    group: 'Bots and conversations',
  },
  {
    id: 'previousBot',
    combo: 'Alt+ArrowUp',
    label: 'Previous bot',
    group: 'Bots and conversations',
  },
  { id: 'nextBot', combo: 'Alt+ArrowDown', label: 'Next bot', group: 'Bots and conversations' },
  {
    id: 'bot1',
    combo: 'Mod+1',
    label: 'Go to bot 1 to 9',
    group: 'Bots and conversations',
    display: 'Mod+1…9',
  },
  { id: 'toggleComputer', combo: 'Mod+J', label: 'Show or hide the computer', group: 'Computer' },
  { id: 'openTerminal', combo: 'Mod+Shift+T', label: 'Open the terminal', group: 'Computer' },
  { id: 'openFiles', combo: 'Mod+Shift+F', label: 'Open the files', group: 'Computer' },
  { id: 'focusComposer', combo: 'Mod+L', label: 'Write a message', group: 'Conversation' },
  { id: 'stop', combo: 'Mod+.', label: 'Stop the bot', group: 'Conversation' },
  {
    id: 'jumpToApproval',
    combo: 'Mod+Shift+A',
    label: 'Go to the question waiting for you',
    group: 'Conversation',
  },
];

export const shortcutById = Object.fromEntries(shortcuts.map((s) => [s.id, s])) as Record<
  ShortcutId,
  Shortcut
>;

const keyNames: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: isMac ? '↩' : 'Enter',
  Escape: 'Esc',
  Backspace: isMac ? '⌫' : 'Backspace',
};

/** Splits a combo into the keys shown to the person, for example ["⌘", "⇧", "N"]. */
export function comboKeys(combo: string): string[] {
  return combo.split('+').map((part) => {
    switch (part) {
      case 'Mod':
        return isMac ? '⌘' : 'Ctrl';
      case 'Shift':
        return isMac ? '⇧' : 'Shift';
      case 'Alt':
        return isMac ? '⌥' : 'Alt';
      default:
        return keyNames[part] ?? part.toUpperCase();
    }
  });
}

export function comboLabel(combo: string): string {
  return comboKeys(combo).join(isMac ? '' : '+');
}

/** For `aria-keyshortcuts`. */
export function ariaKeys(combo: string): string {
  return combo.replace('Mod', isMac ? 'Meta' : 'Control');
}

/** True when the keyboard event is exactly this combo. */
export function matchesCombo(event: KeyboardEvent, combo: string): boolean {
  const parts = combo.split('+');
  const key = parts[parts.length - 1] ?? '';
  const wantMod = parts.includes('Mod');
  const wantShift = parts.includes('Shift');
  const wantAlt = parts.includes('Alt');
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const otherMod = isMac ? event.ctrlKey : event.metaKey;
  if (mod !== wantMod || otherMod || event.altKey !== wantAlt) return false;
  // Shift is implied for some punctuation on some layouts; only enforce it for letters/arrows.
  const isLetter = /^[A-Z]$/i.test(key);
  if ((isLetter || key.startsWith('Arrow')) && event.shiftKey !== wantShift) return false;
  if (key.length === 1) {
    if (isLetter) return event.code === `Key${key.toUpperCase()}`;
    if (/^[0-9]$/.test(key)) return event.code === `Digit${key}` || event.key === key;
    const codes: Record<string, string> = {
      '[': 'BracketLeft',
      ']': 'BracketRight',
      ',': 'Comma',
      '.': 'Period',
      '/': 'Slash',
    };
    return event.key === key || event.code === codes[key];
  }
  return event.key === key;
}

/** True when typing in this element should not trigger single-key shortcuts. */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'range'].includes(type);
  }
  return target.closest('.xterm') !== null;
}

/**
 * In a terminal, plain Ctrl combinations belong to the shell (Ctrl+K, Ctrl+J and so on). The
 * app's own shortcuts are reached there with Cmd on macOS, and with Ctrl+Shift elsewhere
 * (except Ctrl+Shift+C and Ctrl+Shift+V, the usual terminal copy and paste).
 */
export function isAppKeyInTerminal(event: KeyboardEvent): boolean {
  if (isMac) return event.metaKey;
  return event.ctrlKey && event.shiftKey && !['KeyC', 'KeyV'].includes(event.code);
}

/** Shortcuts reached as Ctrl+Shift+<key> from a terminal, outside macOS. */
export const terminalAliases: Readonly<Record<string, ShortcutId>> = {
  KeyK: 'palette',
  KeyJ: 'toggleComputer',
  KeyB: 'toggleRail',
  Comma: 'settings',
  KeyL: 'focusComposer',
};
