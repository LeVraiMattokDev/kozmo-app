import type { ITheme } from '@xterm/xterm';

/** The terminal's colours, read from the current theme's tokens. */
export function terminalTheme(): ITheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string): string => css.getPropertyValue(name).trim();
  const dark =
    css.colorScheme.includes('dark') || document.documentElement.dataset['theme'] === 'dark';
  return {
    background: v('--rail'),
    foreground: v('--fg'),
    cursor: v('--accent'),
    cursorAccent: v('--rail'),
    selectionBackground: dark ? 'rgba(80, 120, 255, 0.35)' : 'rgba(43, 89, 238, 0.22)',
    black: dark ? '#1b1c22' : '#15161a',
    red: v('--danger'),
    green: v('--success'),
    yellow: v('--warning'),
    blue: v('--accent-text'),
    magenta: v('--syn-keyword'),
    cyan: dark ? '#6fd3e6' : '#0b7d93',
    white: dark ? '#c9cbd3' : '#5a5d68',
    brightBlack: v('--fg-3'),
    brightRed: v('--danger'),
    brightGreen: v('--success'),
    brightYellow: v('--warning'),
    brightBlue: v('--accent-text'),
    brightMagenta: v('--syn-attr'),
    brightCyan: dark ? '#9be4f2' : '#0b7d93',
    brightWhite: v('--fg'),
  };
}

/** Calls `onChange` when the app or system theme changes. */
export function watchTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const media = matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    media.removeEventListener('change', onChange);
  };
}

export const terminalFont = {
  fontFamily: "'Geist Mono Variable', ui-monospace, monospace",
  fontSize: 12.5,
  lineHeight: 1.35,
} as const;

/**
 * xterm.js writes its theme and cell sizes into `<style>` elements, which the app's
 * Content-Security-Policy (`style-src 'self'`) refuses to apply. This mirrors them into
 * constructed style sheets, which the policy allows, and keeps them in step.
 */
export function mirrorTerminalStyles(root: HTMLElement): () => void {
  const sheets = new Map<HTMLStyleElement, CSSStyleSheet>();
  const adopt = (sheet: CSSStyleSheet): void => {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  };
  const drop = (sheet: CSSStyleSheet): void => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  };
  const sync = (): void => {
    for (const element of root.querySelectorAll('style')) {
      let sheet = sheets.get(element);
      if (!sheet) {
        sheet = new CSSStyleSheet();
        sheets.set(element, sheet);
        adopt(sheet);
      }
      try {
        sheet.replaceSync(element.textContent);
      } catch {
        // A rule the browser cannot parse: keep the previous one.
      }
    }
    for (const [element, sheet] of sheets) {
      if (element.isConnected) continue;
      drop(sheet);
      sheets.delete(element);
    }
  };
  const observer = new MutationObserver(sync);
  observer.observe(root, { subtree: true, childList: true, characterData: true });
  sync();
  return () => {
    observer.disconnect();
    for (const sheet of sheets.values()) drop(sheet);
    sheets.clear();
  };
}
