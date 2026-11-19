import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { CheckCircle2, ExternalLink, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { KozmoError, type UserError } from '../../../shared/errors';
import type { ProviderInfo, SignInSession } from '../../../shared/model';
import { stripAnsi } from '../../lib/ansi';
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
import { Callout } from '../primitives/States';

function hostOf(link: string): string {
  try {
    return new URL(link).host;
  } catch {
    return 'link';
  }
}

/** What to expect from each provider's own sign-in, in plain words. */
function instructionsFor(provider: ProviderInfo): string {
  const name = provider.name.toLowerCase();
  if (name.includes('claude'))
    return 'Claude Code shows a link. Open it, sign in to your Claude account, then paste the code it gives you here.';
  if (name.includes('codex'))
    return 'Codex shows a link and a code. Open the link, sign in to your ChatGPT account, and enter the code there.';
  if (name.includes('gemini'))
    return 'Gemini CLI shows a link. Open it, sign in to your Google account, and come back here.';
  if (name.includes('opencode'))
    return 'OpenCode asks which provider to use, then shows a link to sign in. Follow its steps here.';
  return `${provider.name} runs its own sign-in below. Follow its steps; links open in your browser.`;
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
  const [links, setLinks] = useState<string[]>([]);
  const sessionRef = useRef<SignInSession | null>(null);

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
    let buffered = '';
    const offOutput = api.on('signIn.output', ({ signInId, data }) => {
      if (signInId !== sessionRef.current?.id) return;
      term.write(data);
      buffered = (buffered + stripAnsi(data)).slice(-4000);
      const found = [...new Set(buffered.match(/https?:\/\/[^\s"'<>]+/g) ?? [])];
      setLinks(found.slice(-2));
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
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Sign in to ${provider.name}`}
      description={instructionsFor(provider)}
      size="lg"
      footer={
        state === 'succeeded' ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <Button variant="ghost" onClick={onClose}>
            {state === 'running' || state === 'starting' ? 'Cancel' : 'Close'}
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
            Every bot that uses {provider.name} can now work.
          </Callout>
        ) : state === 'failed' ? (
          <Callout
            tone="danger"
            icon={<XCircle size={16} className="text-danger" aria-hidden />}
            title="The sign-in did not finish"
          >
            {(session?.error ?? error)?.message ?? 'Try again.'}
          </Callout>
        ) : state === 'cancelled' ? (
          <Callout title="Sign-in stopped">Nothing was saved.</Callout>
        ) : null}
        <div className="relative h-[300px] overflow-hidden rounded-lg border border-line bg-rail">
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
        {links.length > 0 && state === 'running' ? (
          <div className="flex flex-wrap gap-2">
            {links.map((link) => (
              <Button
                key={link}
                size="sm"
                trailing={<ExternalLink size={13} aria-hidden />}
                onClick={() => actions.openExternal(link)}
              >
                Open {hostOf(link)}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
