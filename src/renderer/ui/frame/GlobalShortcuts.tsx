import { useEffect } from 'react';
import { flushSync } from 'react-dom';
import {
  isMac,
  matchesCombo,
  shortcuts,
  terminalAliases,
  type ShortcutId,
} from '../../lib/shortcuts';
import { useKozmoStore } from '../../store/store';
import { useUi } from '../../store/ui';
import { useActions, type Actions } from '../actions';

/** The global keyboard map. Mod-combos work everywhere, including in text fields. */
export function GlobalShortcuts() {
  const actions = useActions();
  const store = useKozmoStore();
  useEffect(() => {
    const run = (id: ShortcutId, a: Actions): boolean => {
      const ui = useUi.getState();
      const hasBot = store.getState().selectedBotId !== null;
      switch (id) {
        case 'palette':
          ui.setPaletteOpen(!ui.paletteOpen);
          return true;
        case 'shortcuts':
          ui.setShortcutsOpen(true);
          return true;
        case 'settings':
          a.openSettings();
          return true;
        case 'toggleRail':
          ui.setRailCollapsed(!ui.railCollapsed);
          return true;
        case 'newConversation':
          if (!hasBot) return false;
          void a.newConversation();
          return true;
        case 'newBot':
          a.newBot();
          return true;
        case 'editBot':
          if (!hasBot) return false;
          a.editBot();
          return true;
        case 'conversations':
          if (!hasBot) return false;
          ui.setView('chat');
          ui.setConversationsOpen(true);
          return true;
        case 'previousConversation':
          a.stepConversation(-1);
          return true;
        case 'nextConversation':
          a.stepConversation(1);
          return true;
        case 'previousBot':
          a.stepBot(-1);
          return true;
        case 'nextBot':
          a.stepBot(1);
          return true;
        case 'toggleComputer':
          if (!hasBot) return false;
          a.toggleComputer();
          return true;
        case 'openTerminal':
          if (!hasBot) return false;
          a.openComputer('terminal');
          return true;
        case 'openFiles':
          if (!hasBot) return false;
          a.openComputer('files');
          return true;
        case 'focusComposer':
          ui.setView('chat');
          ui.focusComposer();
          return true;
        case 'stop':
          a.stop();
          return true;
        case 'jumpToApproval':
          ui.setView('chat');
          ui.focusApproval();
          return true;
        case 'bot1':
          return false;
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat) return;
      // Mod+1…9: bots by position.
      const mod = isMac ? event.metaKey : event.ctrlKey;
      // Dialogs own the keyboard, except for the palette toggle.
      const modalOpen = (): boolean =>
        document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"]') !== null;
      if (mod && !event.shiftKey && !event.altKey && /^Digit[1-9]$/.test(event.code)) {
        if (modalOpen()) return;
        event.preventDefault();
        flushSync(() => actions.selectBotAt(Number(event.code.slice(5)) - 1));
        return;
      }
      // From a terminal, Ctrl+Shift+<key> reaches the app (plain Ctrl belongs to the shell).
      const inTerminal = event.target instanceof Element && event.target.closest('.xterm') !== null;
      const alias =
        inTerminal && !isMac && event.ctrlKey && event.shiftKey
          ? terminalAliases[event.code]
          : undefined;
      if (alias) {
        event.preventDefault();
        flushSync(() => run(alias, actions));
        return;
      }
      for (const shortcut of shortcuts) {
        if (shortcut.id === 'bot1') continue;
        if (!matchesCombo(event, shortcut.combo)) continue;
        if (shortcut.id !== 'palette' && modalOpen()) return;
        // Render the result within this input event, so it is on screen at the next frame.
        const result = { handled: false };
        flushSync(() => {
          result.handled = run(shortcut.id, actions);
        });
        if (result.handled) event.preventDefault();
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions, store]);
  return null;
}
