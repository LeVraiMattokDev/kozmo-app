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
