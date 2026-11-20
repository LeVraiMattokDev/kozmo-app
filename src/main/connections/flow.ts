/**
 * The state of one interactive sign-in, independent of containers and IPC so it can be tested on
 * its own. The sign-in program's terminal output is fed in; the flow finds the sign-in link, the
 * one-time code and (for providers that print one) the token, and decides when the sign-in
 * succeeded or failed.
 *
 *   preparing ──started──► waiting ──token / exit 0 + file / file appeared──► succeeded
 *       │                     │
 *       └──────error──────────┴──exit without credential, timeout, error──► failed
 *   (any state but the last two) ──cancel──► cancelled
 */

export type FlowState =
  'preparing' | 'waiting' | 'verifying' | 'succeeded' | 'failed' | 'cancelled';
export type Completion = 'token-in-output' | 'exit-and-file' | 'file-appears';

/** Removes terminal control sequences, keeping the text a person sees. */
export function stripAnsi(text: string): string {
  /* eslint-disable no-control-regex -- terminal control sequences are exactly what is removed */
  return (
    text
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      // Programs place words with cursor moves instead of spaces.
      .replace(/\x1b\[\d*[CG]/g, ' ')
      .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
      .replace(/\x1b[()][0-9A-Za-z]/g, '')
      .replace(/\x1b[=>78DEHM]/g, '')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
  );
  /* eslint-enable no-control-regex */
}

const URL_PATTERN = /https:\/\/[^\s"'<>`|│]+/g;
/**
 * Terminal hyperlinks (OSC 8): the whole address, however the program wrapped the text it shows
 * for it. Claude Code prints its sign-in link this way.
 */
// eslint-disable-next-line no-control-regex -- the escape sequence is what is matched
const HYPERLINK_PATTERN = /\x1b\]8;[^;\x07\x1b]*;(https:\/\/[^\x07\x1b\s]+)(?:\x07|\x1b\\)/g;
/**
 * Links sign-in programs print that are not where to sign in: documentation, terms and privacy
 * notices (Gemini CLI shows its terms before the sign-in link). Never offered as the sign-in page.
 */
const NOT_A_SIGN_IN_PAGE =
  /^https:\/\/(?:docs\.[^/]+|[^/]+\/(?:[^?#]*\/)?(?:docs?|help|terms|tos|privacy|legal|license)(?:[-/.?#]|$))/i;
/** Device codes as Codex, OpenCode and Pi print them: `ABCD-12345`. */
const CODE_PATTERN = /\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/;
/** Output kept for detection; tokens and links appear near each other. */
const WINDOW_CHARS = 64 * 1024;

export type FlowEvent =
  | { kind: 'link'; url: string }
  | { kind: 'code'; code: string }
  | { kind: 'token'; token: string }
  | { kind: 'verify-file' }
  | { kind: 'state'; state: FlowState; reason: string | null };

export class SignInFlow {
  #state: FlowState = 'preparing';
  #text = '';
  #raw = '';
  #link: string | null = null;
  #code: string | null = null;
  #token: string | null = null;
  #reason: string | null = null;
  readonly #completion: Completion;
  readonly #tokenPattern: RegExp | null;
  readonly #failurePattern: RegExp | null;

  constructor(
    completion: Completion,
    tokenPattern: string | null,
    failurePattern: string | null = null,
  ) {
    this.#completion = completion;
    this.#failurePattern = failurePattern ? new RegExp(failurePattern) : null;
    this.#tokenPattern = tokenPattern
      ? new RegExp(`(?:^|[^A-Za-z0-9_-])(${tokenPattern})(?=[^A-Za-z0-9_-])`)
      : null;
  }

  get state(): FlowState {
    return this.#state;
  }
  get link(): string | null {
    return this.#link;
  }
  get userCode(): string | null {
    return this.#code;
  }
  /** The captured token (token-in-output). Kept only until stored; never logged. */
  get token(): string | null {
    return this.#token;
  }
  /** Why the flow failed, in plain words. */
  get reason(): string | null {
    return this.#reason;
  }
  get finished(): boolean {
    return this.#state === 'succeeded' || this.#state === 'failed' || this.#state === 'cancelled';
  }

  #set(state: FlowState, reason: string | null): FlowEvent[] {
    if (this.finished || this.#state === state) return [];
    this.#state = state;
    this.#reason = reason;
    return [{ kind: 'state', state, reason }];
  }

  /** The sign-in program is running in its terminal. */
  started(): FlowEvent[] {
    return this.#state === 'preparing' ? this.#set('waiting', null) : [];
  }

  /** Feeds terminal output. */
  output(data: string): FlowEvent[] {
    if (this.finished) return [];
    const events: FlowEvent[] = [];
    this.#raw = (this.#raw + data).slice(-WINDOW_CHARS);
    this.#text = (this.#text + stripAnsi(data)).slice(-WINDOW_CHARS);
    // A hyperlink carries the whole address; text may be a piece of one the program wrapped.
    const hyperlinks = [...this.#raw.matchAll(HYPERLINK_PATTERN)].map((m) => m[1] ?? '');
    const printed = [...this.#text.matchAll(URL_PATTERN)].map((m) =>
      m[0].replace(/[.,;:)\]]+$/, ''),
    );
    const usable = (list: string[]): string[] =>
      list.filter((u) => u.length <= 4096 && !NOT_A_SIGN_IN_PAGE.test(u));
    const urls = usable(hyperlinks).length > 0 ? usable(hyperlinks) : usable(printed);
    const url = urls[urls.length - 1];
    // The start of the link already known is that link again, cut at the terminal's width.
    if (url && url !== this.#link && !(this.#link?.startsWith(url) ?? false)) {
      this.#link = url;
      events.push({ kind: 'link', url });
    }
    const code = CODE_PATTERN.exec(this.#text)?.[1];
    if (code && code !== this.#code) {
      this.#code = code;
      events.push({ kind: 'code', code });
    }
    const refusal = this.#failurePattern?.exec(this.#text);
    if (refusal) {
      const said = (refusal[1] ?? refusal[0]).replace(/\s+/g, ' ').trim();
      events.push(...this.#set('failed', said || 'The sign-in was refused.'));
      return events;
    }
    if (this.#completion === 'token-in-output' && this.#tokenPattern) {
      // The token must be followed by something else, so a token still arriving in pieces is
      // never taken half-way. A token the program wrapped over two lines is not recognised (its
      // end cannot be told from the next word): the person pastes it instead.
      const token = this.#tokenPattern.exec(this.#text)?.[1];
      if (token) {
        this.#token = token;
        events.push({ kind: 'token', token });
        events.push(...this.#set('succeeded', null));
      }
    }
    return events;
  }

  /** The sign-in program exited. */
  exited(code: number | null): FlowEvent[] {
    if (this.finished) return [];
    if (this.#completion === 'exit-and-file' && code === 0) {
      return [...this.#set('verifying', null), { kind: 'verify-file' }];
    }
    if (this.#completion === 'token-in-output') {
      return this.#set(
        'failed',
        code === 0
          ? 'The sign-in finished but Kozmo could not read the token. Copy the token it printed and paste it in Connections.'
          : 'The sign-in did not finish.',
      );
    }
    if (this.#completion === 'file-appears') {
      return [...this.#set('verifying', null), { kind: 'verify-file' }];
    }
    return this.#set('failed', 'The sign-in did not finish.');
  }

  /** The credential file was found (or, after `verify-file`, was not). */
  fileChecked(found: boolean): FlowEvent[] {
    if (this.finished) return [];
    if (found) return this.#set('succeeded', null);
    if (this.#state === 'verifying')
      return this.#set('failed', 'The sign-in did not finish, so there is nothing to keep.');
    return [];
  }

  fail(reason: string): FlowEvent[] {
    return this.#set('failed', reason);
  }

  cancel(): FlowEvent[] {
    return this.#set('cancelled', null);
  }
}

/** What a token looks like on screen once Kozmo has hidden it. */
export const TOKEN_MASK = '[token kept by Kozmo]';

/**
 * Hides a token from terminal output before it is shown, even when it arrives in pieces: text
 * that could be the start of a token is held back until it is clearly not one, is complete, or
 * nothing more arrives (then it is hidden anyway). The sign-in flow still sees the raw output.
 */
export class TokenRedactor {
  readonly #prefix: string;
  readonly #token: RegExp;
  #held = '';

  /** `prefix` is the fixed start of every token, for example `sk-ant-oat01-`. */
  constructor(prefix: string) {
    this.#prefix = prefix;
    this.#token = new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[A-Za-z0-9_-]*`, 'g');
  }

  /** Returns what can be shown now. */
  push(data: string): string {
    const text = this.#held + data;
    const hold = this.#holdFrom(text);
    this.#held = text.slice(hold);
    return text.slice(0, hold).replace(this.#token, TOKEN_MASK);
  }

  /** Returns what was held back (hidden if it may be a token). Call when output pauses or ends. */
  flush(): string {
    const text = this.#held;
    this.#held = '';
    // Only text that begins with the whole prefix can hold (part of) a token.
    return text.startsWith(this.#prefix) ? text.replace(this.#token, TOKEN_MASK) : text;
  }

  get holding(): boolean {
    return this.#held !== '';
  }

  /** Where a possible, unfinished token starts in `text` (its length when there is none). */
  #holdFrom(text: string): number {
    // A complete prefix followed only by token characters up to the end: still arriving.
    const lastFull = text.lastIndexOf(this.#prefix);
    if (lastFull >= 0 && /^[A-Za-z0-9_-]*$/.test(text.slice(lastFull + this.#prefix.length)))
      return lastFull;
    // The end of the text is the beginning of the prefix.
    for (let length = Math.min(this.#prefix.length - 1, text.length); length > 0; length--) {
      if (this.#prefix.startsWith(text.slice(text.length - length))) return text.length - length;
    }
    return text.length;
  }
}
