/**
 * Interface preferences kept on this machine (panel sizes, the last conversation of each bot,
 * drafts). They live in localStorage: renderer-only, small, and never anything secret.
 */
const PREFIX = 'kozmo.v1.';

export function readPref<T>(key: string, fallback: T, isValid: (value: unknown) => value is T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return isValid(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

const pending = new Map<string, unknown>();
let timer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  timer = null;
  for (const [key, value] of pending) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch {
      // Storage full or unavailable: preferences are a convenience, never required.
    }
  }
  pending.clear();
}

/** Writes soon, batched, off the interaction path. */
export function writePref(key: string, value: unknown): void {
  pending.set(key, value);
  timer ??= setTimeout(flush, 400);
}

export function flushPrefs(): void {
  if (timer) clearTimeout(timer);
  flush();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPrefs);
  window.addEventListener('beforeunload', flushPrefs);
}

export const isRecordOf =
  <T>(check: (value: unknown) => value is T) =>
  (value: unknown): value is Record<string, T> =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(check);

export const isString = (value: unknown): value is string => typeof value === 'string';
export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
export const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);
