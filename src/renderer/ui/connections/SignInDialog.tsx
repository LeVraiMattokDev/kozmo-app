import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { CheckCircle2, ExternalLink, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { KozmoError, type UserError } from '../../../shared/errors';
import type { ProviderInfo, SignInSession } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { useApi } from '../../store/store';
import { useActions } from '../actions';
import {
  mirrorTerminalStyles,
  terminalFont,
  terminalTheme,
  watchTheme,
} from '../computer/xtermTheme';
import { Button, Spinner } from '../primitives/Button';
import { Modal } from '../primitives/Overlay';
import { CopyButton } from '../primitives/CopyButton';
import { Callout } from '../primitives/States';
import { TokenForm } from './TokenForm';

function hostOf(link: string): string {
  try {
    return new URL(link).host;
  } catch {
    return 'link';
  }
}

/**
 * The provider's own sign-in command, shown as a terminal. Kozmo stores the result; it never
 * sees the password.
 */
export default function SignInDialog({
  provider,
  onClose,
  onUnavailable,
}: {
  provider: ProviderInfo;
  onClose: () => void;
  onUnavailable: (error: UserError) => void;
}) {
  const api = useApi();
  const actions = useActions();
  // The dialog's content mounts after the dialog itself (it is portalled), so the terminal's
  // host is tracked as state rather than read from a ref in the first effect.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [session, setSession] = useState<SignInSession | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [pasting, setPasting] = useState(false);
  const sessionRef = useRef<SignInSession | null>(null);
  const method = provider.connectionMethods.find((m) => m.method === 'subscription');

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
    const stopStyles = mirrorTerminalStyles(host);
    term.open(host);
    fit.fit();
    const stopTheme = watchTheme(() => {
      term.options.theme = terminalTheme();
    });
    let live = true;
    // The core finds the sign-in link and code in this output; the terminal only shows it.
    const offOutput = api.on('signIn.output', ({ signInId, data }) => {
      if (signInId !== sessionRef.current?.id) return;
      term.write(data);
    });
    const offChanged = api.on('signIn.changed', ({ session: next }) => {
      if (next.id !== sessionRef.current?.id) return;
      sessionRef.current = next;
      setSession(next);
    });
    const input = term.onData((data) => {
      const current = sessionRef.current;
      if (current?.state === 'running')
        api
          .invoke('connections.signIn.input', { signInId: current.id, data })
          .catch(() => undefined);
    });
    const observer = new ResizeObserver(() => {
      fit.fit();
      const current = sessionRef.current;
      if (current?.state === 'running')
        api
          .invoke('connections.signIn.resize', {
            signInId: current.id,
            cols: term.cols,
            rows: term.rows,
          })
          .catch(() => undefined);
    });
    observer.observe(host);
    void api
      .invoke('connections.signIn.start', {
        providerId: provider.id,
        method: 'subscription',
        cols: Math.max(10, term.cols),
        rows: Math.max(2, term.rows),
      })
      .then((started) => {
        if (!live) {
          void api
            .invoke('connections.signIn.cancel', { signInId: started.id })
            .catch(() => undefined);
          return;
        }
        sessionRef.current = started;
        setSession(started);
        term.focus();
      })
      .catch((e: unknown) => {
        if (e instanceof KozmoError && e.code === 'NOT_AVAILABLE_YET')
          onUnavailable(e.toUserError());
        else setError(asUserError(e));
      });
    return () => {
      live = false;
      const current = sessionRef.current;
      if (current?.state === 'running')
        void api
          .invoke('connections.signIn.cancel', { signInId: current.id })
          .catch(() => undefined);
      offOutput();
      offChanged();
      input.dispose();
      observer.disconnect();
      stopTheme();
      term.dispose();
      stopStyles();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one session per dialog.
  }, [host]);

  const state = session?.state ?? (error ? 'failed' : 'starting');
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
        session?.instructions ??
        method?.instructions ??
        `${provider.name} runs its own sign-in below. Follow its steps.`
      }
      size="xl"
      footer={
        state === 'succeeded' ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <Button variant="ghost" onClick={onClose}>
            {live ? 'Cancel' : 'Close'}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-3">
        {state === 'succeeded' ? (
          <Callout
            tone="accent"
            icon={<CheckCircle2 size={16} className="text-success" aria-hidden />}
            title={`${provider.name} is connected`}
          >
            Every bot that uses {provider.name} can now work. Kozmo marks it verified once a bot has
            answered with it.
          </Callout>
        ) : state === 'failed' ? (
          <Callout
            tone="danger"
            icon={<XCircle size={16} className="text-danger" aria-hidden />}
            title="The sign-in did not finish"
          >
            {(session?.error ?? error)?.message ?? 'Try again.'} Nothing was saved.
          </Callout>
        ) : state === 'cancelled' ? (
          <Callout title="Sign-in stopped">Nothing was saved.</Callout>
        ) : null}
        <div className="flex flex-col gap-4 md:flex-row">
          <div className="relative h-[320px] min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-rail">
            <div
              ref={setHost}
              className="absolute inset-0"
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
            className="flex shrink-0 flex-col gap-4 md:w-[240px]"
            aria-label="Sign-in steps"
            data-testid="sign-in-steps"
          >
            <section className="flex flex-col gap-1.5">
              <h3 className="text-xs font-semibold tracking-[0.04em] text-fg-3 uppercase">
                Sign-in page
              </h3>
              {link ? (
                <>
                  <span
                    className="flex items-center gap-1 rounded-md border border-line bg-surface py-1 pr-1 pl-2"
                    data-testid="sign-in-link"
                  >
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-xs text-fg"
                      title={link}
                    >
                      {hostOf(link)}
                    </span>
                    <CopyButton text={link} label="Copy the link" />
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!live}
                    trailing={<ExternalLink size={13} aria-hidden />}
                    onClick={() => actions.openExternal(link)}
                  >
                    Open in browser
                  </Button>
                </>
              ) : live ? (
                <p className="flex items-center gap-2 text-xs text-fg-2">
                  <Spinner size={12} />
                  {state === 'starting'
                    ? 'Preparing a sign-in computer…'
                    : 'Waiting for it to show a link. Answer its questions in the terminal if it asks.'}
                </p>
              ) : (
                <p className="text-xs text-fg-3">No link was shown.</p>
              )}
            </section>
            {code ? (
              <section className="flex flex-col gap-1.5">
                <h3 className="text-xs font-semibold tracking-[0.04em] text-fg-3 uppercase">
                  Code to enter there
                </h3>
                <span
                  className="flex items-center gap-1 rounded-md border border-line bg-surface py-1 pr-1 pl-2"
                  data-testid="sign-in-code"
                >
                  <span className="min-w-0 flex-1 font-mono text-lg font-semibold tracking-[0.08em] text-fg select-all">
                    {code}
                  </span>
                  <CopyButton text={code} label="Copy the code" />
                </span>
              </section>
            ) : null}
            {live && link ? (
              <p className="text-xs text-fg-2">
                {code
                  ? 'Enter the code on that page and approve. This window updates by itself.'
                  : 'Sign in on that page. If it gives you a code, paste it into the terminal.'}
              </p>
            ) : null}
            {method?.acceptsPastedToken && state !== 'succeeded' ? (
              pasting ? (
                <TokenForm provider={provider} onDone={onClose} compact />
              ) : (
                <button
                  type="button"
                  className="self-start text-xs text-accent-text underline underline-offset-2"
                  onClick={() => setPasting(true)}
                >
                  Already have a token? Paste it
                </button>
              )
            ) : null}
          </aside>
        </div>
      </div>
    </Modal>
  );
}
