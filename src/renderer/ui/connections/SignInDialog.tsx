import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { Check, ChevronDown, ExternalLink, RotateCw, XCircle } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { KozmoError, type UserError } from '../../../shared/errors';
import type { ProviderInfo, SignInSession } from '../../../shared/model';
import { stripAnsi } from '../../lib/ansi';
import { asUserError } from '../../lib/errors';
import { cx } from '../../lib/format';
import { useApi } from '../../store/store';
import { useActions } from '../actions';
import { handleClipboardKey } from '../computer/xtermClipboard';
import {
  mirrorTerminalStyles,
  terminalFont,
  terminalTheme,
  watchTheme,
} from '../computer/xtermTheme';
import { Button, Spinner } from '../primitives/Button';
import { CopyButton } from '../primitives/CopyButton';
import { Input } from '../primitives/Form';
import { Modal } from '../primitives/Overlay';
import { Callout } from '../primitives/States';
import { TokenForm } from './TokenForm';

interface DialogProps {
  provider: ProviderInfo;
  onClose: () => void;
  onUnavailable: (error: UserError) => void;
}

/**
 * Signs in to a provider with the provider's own program, which runs in a short-lived computer.
 * Kozmo keeps the result; it never sees the password. Most providers only need a link opened
 * and a code carried one way or the other, so that is all the dialog shows; programs that ask
 * questions of their own first get their terminal.
 */
export default function SignInDialog(props: DialogProps) {
  const guide =
    props.provider.connectionMethods.find((m) => m.method === 'subscription')?.guide ?? 'terminal';
  // Starting over is a new sign-in: a new session and a fresh dialog body.
  const [attempt, setAttempt] = useState(0);
  const retry = (): void => setAttempt((n) => n + 1);
  return guide === 'terminal' ? (
    <TerminalSignIn key={attempt} {...props} onRetry={retry} />
  ) : (
    <GuidedSignIn key={attempt} {...props} onRetry={retry} />
  );
}

// --- The session -------------------------------------------------------------------------------

interface SessionHandle {
  session: SignInSession | null;
  error: UserError | null;
  /** `starting` until the core answered, then the session's own state. */
  state: 'starting' | SignInSession['state'];
  input: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  submitCode: (code: string) => Promise<void>;
}

/**
 * One sign-in session for the life of the component. `size` is read when the session starts
 * (`null` delays the start until the terminal was measured); `onOutput` receives what the
 * program prints, including what arrived before the session's id was known.
 */
function useSignInSession(
  provider: ProviderInfo,
  size: { cols: number; rows: number } | null,
  onOutput: (data: string) => void,
  onUnavailable: (error: UserError) => void,
): SessionHandle {
  const api = useApi();
  const [session, setSession] = useState<SignInSession | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const sessionRef = useRef<SignInSession | null>(null);
  const outputRef = useRef(onOutput);
  const ready = size !== null;
  const sizeRef = useRef(size);

  useEffect(() => {
    outputRef.current = onOutput;
    sizeRef.current = size;
  });

  useEffect(() => {
    if (!ready) return;
    let live = true;
    // The core starts printing before it has answered the call that gives the session its id.
    let early: { signInId: string; data: string }[] | null = [];
    let earlySession: SignInSession | null = null;
    const offOutput = api.on('signIn.output', (event) => {
      if (early) early.push(event);
      else if (event.signInId === sessionRef.current?.id) outputRef.current(event.data);
    });
    const offChanged = api.on('signIn.changed', ({ session: next }) => {
      if (early) earlySession = next;
      else if (next.id === sessionRef.current?.id) {
        sessionRef.current = next;
        setSession(next);
      }
    });
    // Started after this tick, so a component mounted twice in development starts one session.
    const timer = setTimeout(() => {
      const initial = sizeRef.current ?? { cols: 80, rows: 24 };
      api
        .invoke('connections.signIn.start', {
          providerId: provider.id,
          method: 'subscription',
          cols: Math.max(10, initial.cols),
          rows: Math.max(2, initial.rows),
        })
        .then((started) => {
          if (!live) {
            api
              .invoke('connections.signIn.cancel', { signInId: started.id })
              .catch(() => undefined);
            return;
          }
          const latest = earlySession?.id === started.id ? earlySession : started;
          sessionRef.current = latest;
          setSession(latest);
          for (const event of early ?? [])
            if (event.signInId === started.id) outputRef.current(event.data);
          early = null;
        })
        .catch((e: unknown) => {
          early = null;
          if (!live) return;
          if (e instanceof KozmoError && e.code === 'NOT_AVAILABLE_YET')
            onUnavailable(e.toUserError());
          else setError(asUserError(e));
        });
    }, 0);
    return () => {
      live = false;
      clearTimeout(timer);
      const current = sessionRef.current;
      if (current?.state === 'running')
        api.invoke('connections.signIn.cancel', { signInId: current.id }).catch(() => undefined);
      offOutput();
      offChanged();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one session per mounted dialog.
  }, [ready]);

  const running = (): SignInSession | null =>
    sessionRef.current?.state === 'running' ? sessionRef.current : null;
  return {
    session,
    error,
    state: session?.state ?? (error ? 'failed' : 'starting'),
    input: (data) => {
      const current = running();
      if (current)
        api
          .invoke('connections.signIn.input', { signInId: current.id, data })
          .catch(() => undefined);
    },
    resize: (cols, rows) => {
      const current = running();
      if (current)
        api
          .invoke('connections.signIn.resize', { signInId: current.id, cols, rows })
          .catch(() => undefined);
    },
    submitCode: async (code) => {
      const current = running();
      if (!current) throw new KozmoError('NOT_FOUND', 'This sign-in has ended. Start over.');
      await api.invoke('connections.signIn.submitCode', { signInId: current.id, code });
    },
  };
}

/** What a program printed, as plain lines: for the details of a guided sign-in. */
function readableOutput(raw: string): string {
  // Programs place words with cursor moves instead of spaces.
  // eslint-disable-next-line no-control-regex -- the escape sequence is what is matched
  const spaced = raw.replace(/\u001b\[\d*[CG]/g, ' ').replace(/\r+\n/g, '\n');
  const lines = stripAnsi(spaced)
    .split('\n')
    // Frames drawn around the text are as wide as the hidden terminal: only the words matter.
    .map((line) => line.replace(/[\u2500-\u257f\ufffd]/g, '').trim());
  const kept: string[] = [];
  for (const line of lines) {
    // A redrawn screen repeats itself; blank lines carry nothing.
    if (line === '' || line === kept[kept.length - 1]) continue;
    kept.push(line);
  }
  return kept.join('\n').trim().slice(-6000);
}

// --- Shared pieces -----------------------------------------------------------------------------

function Outcome({
  state,
  provider,
  message,
}: {
  state: SessionHandle['state'];
  provider: ProviderInfo;
  message: string | null;
}) {
  if (state === 'failed')
    return (
      <Callout
        tone="danger"
        icon={<XCircle size={16} className="text-danger" aria-hidden />}
        title="The sign-in did not finish"
      >
        {message ?? 'Try again.'} Nothing was saved.
      </Callout>
    );
  if (state === 'cancelled') return <Callout title="Sign-in stopped">Nothing was saved.</Callout>;
  if (state === 'succeeded')
    return (
      <div
        className="anim-pop-in flex flex-col items-center gap-3 px-6 py-8 text-center"
        role="status"
        data-testid="sign-in-success"
      >
        <span className="flex size-14 items-center justify-center rounded-full bg-success-soft text-success">
          <Check size={28} strokeWidth={2.5} aria-hidden />
        </span>
        <div className="text-lg font-semibold tracking-[-0.01em] text-fg">
          {provider.name} is connected
        </div>
        <p className="max-w-[360px] text-sm text-fg-2">
          Every bot that uses {provider.name} can now work. Kozmo marks the connection verified the
          first time a bot answers with it.
        </p>
      </div>
    );
  return null;
}

function footerFor(
  state: SessionHandle['state'],
  onClose: () => void,
  onRetry: () => void,
): ReactNode {
  if (state === 'succeeded')
    return (
      <Button variant="primary" onClick={onClose}>
        Done
      </Button>
    );
  if (state === 'failed' || state === 'cancelled')
    return (
      <>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        <Button variant="primary" icon={<RotateCw size={14} aria-hidden />} onClick={onRetry}>
          Try again
        </Button>
      </>
    );
  return (
    <Button variant="ghost" onClick={onClose}>
      Cancel
    </Button>
  );
}

function hostOf(link: string): string {
  try {
    return new URL(link).host;
  } catch {
    return 'the sign-in page';
  }
}

// --- Guided: a link to open and a code to carry ------------------------------------------------

type StepState = 'todo' | 'active' | 'done';

function Step({
  index,
  state,
  title,
  last = false,
  children,
}: {
  index: number;
  state: StepState;
  title: string;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li
      className="relative flex gap-4 pb-6 last:pb-0"
      data-step={index}
      data-state={state}
      aria-current={state === 'active' ? 'step' : undefined}
    >
      {last ? null : (
        <span
          aria-hidden
          className={cx(
            'absolute top-8 bottom-0 left-[13px] w-px',
            state === 'done' ? 'bg-success/50' : 'bg-line',
          )}
        />
      )}
      <span
        aria-hidden
        className={cx(
          'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors duration-(--dur)',
          state === 'done'
            ? 'bg-success-soft text-success'
            : state === 'active'
              ? 'bg-accent text-accent-fg'
              : 'border border-line bg-surface text-fg-3',
        )}
      >
        {state === 'done' ? <Check size={14} strokeWidth={2.5} /> : index}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-0.5">
        <h3 className={cx('text-sm font-semibold', state === 'todo' ? 'text-fg-3' : 'text-fg')}>
          {title}
        </h3>
        {children}
      </div>
    </li>
  );
}

function LinkActions({
  link,
  disabled,
  onOpened,
}: {
  link: string;
  disabled: boolean;
  onOpened: () => void;
}) {
  const actions = useActions();
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="sign-in-link">
      <Button
        variant="primary"
        disabled={disabled}
        trailing={<ExternalLink size={14} aria-hidden />}
        onClick={() => {
          actions.openExternal(link);
          onOpened();
        }}
      >
        Open {hostOf(link)}
      </Button>
      <span className="flex items-center gap-1 text-xs text-fg-2">
        <CopyButton text={link} label="Copy the link" onCopied={onOpened} />
        or copy the link
      </span>
    </div>
  );
}

function GuidedSignIn({
  provider,
  onClose,
  onUnavailable,
  onRetry,
}: DialogProps & { onRetry: () => void }) {
  const method = provider.connectionMethods.find((m) => m.method === 'subscription');
  const [output, setOutput] = useState('');
  const handle = useSignInSession(
    provider,
    { cols: 120, rows: 40 },
    (data) => setOutput((text) => (text + data).slice(-200_000)),
    onUnavailable,
  );
  const { session, state } = handle;
  const [opened, setOpened] = useState(false);
  const [code, setCode] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [slow, setSlow] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const [pasting, setPasting] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const guide = session?.guide ?? method?.guide ?? 'paste-code';
  const link = session?.link ?? null;
  const userCode = session?.userCode ?? null;
  const live = state === 'running' || state === 'starting';
  const ended = !live;
  const log = details ? readableOutput(output) : '';
  // While the sign-in computer is prepared, its last line says what is happening.
  const progress = link ? '' : (readableOutput(output).split('\n').pop() ?? '');

  useEffect(() => {
    if (!submitted || !live) return;
    const timer = setTimeout(() => setSlow(true), 20_000);
    return () => clearTimeout(timer);
  }, [submitted, live]);

  const submit = (): void => {
    const value = code.trim();
    if (!value) {
      setSubmitError('Paste the code first.');
      return;
    }
    setSubmitError(null);
    setSubmitted(true);
    setSlow(false);
    handle.submitCode(value).catch((e: unknown) => {
      setSubmitted(false);
      setSubmitError(asUserError(e).message);
    });
  };

  const waitingForLink = (
    <p className="flex items-center gap-2 text-sm text-fg-2" role="status">
      <Spinner size={14} />
      <span className="min-w-0 truncate">
        {state === 'starting' || !progress ? 'Preparing the sign-in…' : progress}
      </span>
    </p>
  );

  const steps =
    guide === 'device-code' ? (
      <ol className="flex flex-col" data-testid="sign-in-steps">
        <Step
          index={1}
          state={userCode ? (opened ? 'done' : 'active') : 'active'}
          title="Copy your one-time code"
        >
          {userCode ? (
            <div
              className="flex items-center gap-3 self-start rounded-lg border border-line bg-surface py-2 pr-2 pl-4"
              data-testid="sign-in-code"
            >
              <span className="font-mono text-2xl font-semibold tracking-[0.12em] text-fg select-all">
                {userCode}
              </span>
              <CopyButton text={userCode} label="Copy the code" variant="button" />
            </div>
          ) : (
            waitingForLink
          )}
        </Step>
        <Step
          index={2}
          state={!userCode || !link ? 'todo' : opened ? 'done' : 'active'}
          title={`Enter it on ${link ? hostOf(link) : 'the sign-in page'}`}
        >
          {link && userCode ? (
            <>
              <LinkActions link={link} disabled={ended} onOpened={() => setOpened(true)} />
              <p className="text-xs text-fg-2">
                Sign in there, type the code and approve. Only continue if you started this sign-in
                yourself.
              </p>
            </>
          ) : null}
        </Step>
        <Step index={3} state={opened ? 'active' : 'todo'} title="Approve, and you are done" last>
          {opened ? (
            <p className="flex items-center gap-2 text-sm text-fg-2" role="status">
              <Spinner size={14} /> Waiting for your approval. This window finishes by itself.
            </p>
          ) : null}
        </Step>
      </ol>
    ) : (
      <ol className="flex flex-col" data-testid="sign-in-steps">
        <Step
          index={1}
          state={link ? (opened || submitted ? 'done' : 'active') : 'active'}
          title={`Sign in on ${link ? hostOf(link) : `${provider.name}’s page`}`}
        >
          {link ? (
            <>
              <LinkActions
                link={link}
                disabled={ended}
                onOpened={() => {
                  setOpened(true);
                  codeInput.current?.focus();
                }}
              />
              <p className="text-xs text-fg-2">
                It opens in your browser. Sign in and approve; the page then shows you a code.
              </p>
            </>
          ) : (
            waitingForLink
          )}
        </Step>
        <Step
          index={2}
          state={!link ? 'todo' : submitted ? 'done' : opened ? 'active' : 'todo'}
          title="Paste the code the page shows you"
        >
          {link ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <div className="flex gap-2">
                <Input
                  ref={codeInput}
                  value={code}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={ended || submitted}
                  placeholder="Paste the code here"
                  aria-label="Code from the sign-in page"
                  aria-invalid={submitError ? true : undefined}
                  className="font-mono"
                  data-testid="sign-in-code-input"
                  onChange={(e) => {
                    setCode(e.target.value);
                    if (e.target.value.trim()) setOpened(true);
                  }}
                />
                <Button
                  type="submit"
                  variant={code.trim() ? 'primary' : 'secondary'}
                  disabled={ended}
                  pending={submitted && live}
                >
                  Connect
                </Button>
              </div>
              {submitError ? <p className="text-xs text-danger">{submitError}</p> : null}
              {submitted && live ? (
                <p className="text-xs text-fg-2" role="status">
                  {slow
                    ? 'Still checking. If the code was mistyped or has expired, start over to get a new one.'
                    : `Checking the code with ${provider.name}…`}
                </p>
              ) : null}
              {slow && live ? (
                <Button
                  size="sm"
                  className="self-start"
                  icon={<RotateCw size={13} aria-hidden />}
                  onClick={onRetry}
                >
                  Start over
                </Button>
              ) : null}
            </form>
          ) : null}
        </Step>
      </ol>
    );

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Sign in to ${provider.name}`}
      description={
        state === 'succeeded' ? undefined : (session?.instructions ?? method?.instructions)
      }
      size="md"
      footer={footerFor(state, onClose, onRetry)}
    >
      <div className="flex flex-col gap-4 pt-1">
        <Outcome
          state={state}
          provider={provider}
          message={(session?.error ?? handle.error)?.message ?? null}
        />
        {state === 'succeeded' ? null : (
          <>
            {live ? steps : null}
            <div className="flex flex-col gap-2 border-t border-line pt-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs text-fg-2 hover:text-fg"
                  aria-expanded={details}
                  onClick={() => setDetails((shown) => !shown)}
                >
                  <ChevronDown
                    size={13}
                    aria-hidden
                    className={cx(
                      'transition-transform duration-(--dur)',
                      details ? '' : '-rotate-90',
                    )}
                  />
                  What {provider.name} says
                </button>
                {method?.acceptsPastedToken && !pasting ? (
                  <button
                    type="button"
                    className="text-xs text-fg-2 underline underline-offset-2 hover:text-fg"
                    onClick={() => setPasting(true)}
                  >
                    I already have a token
                  </button>
                ) : null}
              </div>
              {details ? (
                <pre
                  className="max-h-40 overflow-auto rounded-md border border-line bg-sunken p-2.5 font-mono text-2xs leading-4 whitespace-pre-wrap text-fg-2"
                  data-testid="sign-in-details"
                >
                  {log || 'Nothing yet.'}
                </pre>
              ) : null}
              {pasting ? <TokenForm provider={provider} onDone={onClose} compact /> : null}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// --- Terminal: the program asks its own questions first ----------------------------------------

function TerminalSignIn({
  provider,
  onClose,
  onUnavailable,
  onRetry,
}: DialogProps & { onRetry: () => void }) {
  const actions = useActions();
  const method = provider.connectionMethods.find((m) => m.method === 'subscription');
  // The dialog's content mounts after the dialog itself (it is portalled), so the terminal's
  // host is tracked as state rather than read from a ref in the first effect.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ cols: number; rows: number } | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const early = useRef('');
  const handle = useSignInSession(
    provider,
    size,
    (data) => {
      if (termRef.current) termRef.current.write(data);
      else early.current += data;
    },
    onUnavailable,
  );
  const handleRef = useRef(handle);
  useEffect(() => {
    handleRef.current = handle;
  });
  const { session, state } = handle;

  useEffect(() => {
    if (!host) return;
    const term = new Terminal({
      ...terminalFont,
      theme: terminalTheme(),
      cursorBlink: true,
      convertEol: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_e, uri) => actions.openExternal(uri)));
    term.attachCustomKeyEventHandler((event) => !handleClipboardKey(term, event));
    const stopStyles = mirrorTerminalStyles(host);
    term.open(host);
    fit.fit();
    termRef.current = term;
    if (early.current) term.write(early.current);
    early.current = '';
    const stopTheme = watchTheme(() => {
      term.options.theme = terminalTheme();
    });
    const input = term.onData((data) => handleRef.current.input(data));
    const observer = new ResizeObserver(() => {
      fit.fit();
      handleRef.current.resize(term.cols, term.rows);
    });
    observer.observe(host);
    // Measured: the session can start at the terminal's real size.
    setSize({ cols: term.cols, rows: term.rows });
    term.focus();
    return () => {
      input.dispose();
      observer.disconnect();
      stopTheme();
      term.dispose();
      stopStyles();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one terminal per dialog.
  }, [host]);

  const link = session?.link ?? null;
  const code = session?.userCode ?? null;
  const live = state === 'running' || state === 'starting';
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Sign in to ${provider.name}`}
      description={
        state === 'succeeded'
          ? undefined
          : (session?.instructions ??
            method?.instructions ??
            `${provider.name} runs its own sign-in below. Follow its steps.`)
      }
      size="xl"
      footer={footerFor(state, onClose, onRetry)}
    >
      <div className="flex flex-col gap-3">
        <Outcome
          state={state}
          provider={provider}
          message={(session?.error ?? handle.error)?.message ?? null}
        />
        <div className={cx('flex flex-col gap-4 md:flex-row', state === 'succeeded' && 'hidden')}>
          <div className="relative h-[340px] min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-rail">
            <div
              ref={setHost}
              className="absolute inset-0 p-2"
              role="application"
              aria-label={`${provider.name} sign-in`}
            />
            {state === 'starting' ? (
              <div
                className="absolute inset-0 flex items-center justify-center gap-2 bg-rail text-sm text-fg-2"
                role="status"
              >
                <Spinner /> Starting {provider.name}’s sign-in…
              </div>
            ) : null}
          </div>
          <aside
            className="flex shrink-0 flex-col gap-4 md:w-[250px]"
            aria-label="Sign-in steps"
            data-testid="sign-in-steps"
          >
            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold tracking-[0.04em] text-fg-3 uppercase">
                Sign-in page
              </h3>
              {link ? (
                <LinkActions link={link} disabled={!live} onOpened={() => undefined} />
              ) : live ? (
                <p className="text-xs text-fg-2">
                  Answer its questions in the terminal: arrow keys to choose, Enter to confirm. The
                  link appears here once it shows one.
                </p>
              ) : (
                <p className="text-xs text-fg-3">No link was shown.</p>
              )}
            </section>
            {code ? (
              <section className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold tracking-[0.04em] text-fg-3 uppercase">
                  Code to enter there
                </h3>
                <div
                  className="flex items-center gap-2 self-start rounded-lg border border-line bg-surface py-1.5 pr-1.5 pl-3"
                  data-testid="sign-in-code"
                >
                  <span className="font-mono text-lg font-semibold tracking-[0.1em] text-fg select-all">
                    {code}
                  </span>
                  <CopyButton text={code} label="Copy the code" />
                </div>
              </section>
            ) : null}
            {live ? (
              <p className="text-xs text-fg-3">
                Paste into the terminal with Ctrl+V, or with a right click.
              </p>
            ) : null}
          </aside>
        </div>
      </div>
    </Modal>
  );
}
