/**
 * Copying text. The interface holds no browser permission, so the async clipboard API is refused
 * and a selection-based copy fails inside dialogs (they keep focus to themselves). The app's main
 * process writes to the clipboard instead; `main.tsx` installs that writer at start.
 */
type ClipboardWriter = (text: string) => Promise<void>;

let writer: ClipboardWriter | null = null;

export function setClipboardWriter(next: ClipboardWriter | null): void {
  writer = next;
}

/** Copies `text`; resolves whether it really reached the clipboard. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (writer) await writer(text);
    else await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
