import type { Terminal } from '@xterm/xterm';
import { copyText } from '../../lib/clipboard';

/**
 * Copy and paste keys in a terminal. Returns true when the key is one of them, so the terminal
 * must not send it to the program:
 * - Ctrl+V, Ctrl+Shift+V, Cmd+V and Shift+Insert paste (the browser's own paste then reaches the
 *   terminal);
 * - Ctrl+Shift+C and Cmd+C copy the selection; plain Ctrl+C copies when text is selected and
 *   interrupts the program otherwise.
 */
export function handleClipboardKey(term: Terminal, event: KeyboardEvent): boolean {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if ((mod && !event.altKey && key === 'v') || (event.shiftKey && event.key === 'Insert'))
    return true;
  if (mod && !event.altKey && key === 'c') {
    const selected = term.hasSelection();
    if (!selected && !event.shiftKey && !event.metaKey) return false;
    if (event.type === 'keydown') {
      event.preventDefault();
      if (selected) {
        void copyText(term.getSelection());
        term.clearSelection();
      }
    }
    return true;
  }
  return false;
}
