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
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-Za-z]/g, '')
    .replace(/\x1b[=>78DEHM]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  /* eslint-enable no-control-regex */
}

const URL_PATTERN = /https:\/\/[^\s"'<>`|│]+/g;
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
  #link: string | null = null;
  #code: string | null = null;
  #token: string | null = null;
  #reason: string | null = null;
  readonly #completion: Completion;
  readonly #tokenPattern: RegExp | null;

  constructor(completion: Completion, tokenPattern: string | null) {
    this.#completion = completion;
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
    this.#text = (this.#text + stripAnsi(data)).slice(-WINDOW_CHARS);
    const urls = [...this.#text.matchAll(URL_PATTERN)].map((m) => m[0].replace(/[.,;:)\]]+$/, ''));
    const url = urls[urls.length - 1];
    if (url && url !== this.#link && url.length <= 4096) {
      this.#link = url;
      events.push({ kind: 'link', url });
    }
    const code = CODE_PATTERN.exec(this.#text)?.[1];
    if (code && code !== this.#code) {
      this.#code = code;
      events.push({ kind: 'code', code });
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
