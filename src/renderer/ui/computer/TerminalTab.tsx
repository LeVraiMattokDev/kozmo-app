import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { Info, RotateCw, SquareTerminal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { UserError } from '../../../shared/errors';
import type { TerminalSession } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { isAppKeyInTerminal } from '../../lib/shortcuts';
import { useApi } from '../../store/store';
import { useActions } from '../actions';
import { Button } from '../primitives/Button';
import { ErrorState } from '../primitives/States';
import { handleClipboardKey } from './xtermClipboard';
import { mirrorTerminalStyles, terminalFont, terminalTheme, watchTheme } from './xtermTheme';

/**
 * A terminal on the bot's computer. Mounted once per computer and kept while the panel lives;
 * xterm stops drawing when hidden. A local computer has no TTY: the terminal then edits each
 * line itself and sends it on Enter.
 */
export default function TerminalTab({
  computerId,
  active,
}: {
  computerId: string;
  active: boolean;
}) {
  const api = useApi();
  const actions = useActions();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionRef = useRef<TerminalSession | null>(null);
  const [session, setSession] = useState<TerminalSession | null>(null);
  const [exit, setExit] = useState<number | null | 'none'>('none');
  const [error, setError] = useState<UserError | null>(null);
  const [starting, setStarting] = useState(false);
  const [generation, setGeneration] = useState(0);

  // Create xterm once.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      ...terminalFont,
      theme: terminalTheme(),
      cursorBlink: true,
      allowProposedApi: false,
      scrollback: 5000,
      convertEol: false,
      macOptionIsMeta: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    // App shortcuts pass through the terminal (see isAppKeyInTerminal).
    term.attachCustomKeyEventHandler(
      (event) => !isAppKeyInTerminal(event) && !handleClipboardKey(term, event),
    );
    term.loadAddon(new WebLinksAddon((_event, uri) => actions.openExternal(uri)));
    const stopStyles = mirrorTerminalStyles(host);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    const stopTheme = watchTheme(() => {
      term.options.theme = terminalTheme();
    });
    return () => {
      stopTheme();
      term.dispose();
      stopStyles();
      termRef.current = null;
    };
  }, [actions]);

  // Open a session on the computer (again after an exit, on request).
  const open = useCallback(async () => {
    const term = termRef.current;
    if (!term) return;
    setStarting(true);
    setError(null);
    try {
      fitRef.current?.fit();
      const opened = await api.invoke('computers.openTerminal', {
        computerId,
        cols: Math.max(10, term.cols),
        rows: Math.max(2, term.rows),
      });
      // Closed while it opened (another bot was picked): nobody will use this session.
      if (termRef.current !== term) {
        api.invoke('terminals.close', { terminalId: opened.id }).catch(() => undefined);
        return;
      }
      sessionRef.current = opened;
      setSession(opened);
      setExit('none');
      term.options.convertEol = !opened.tty;
      if (active) term.focus();
    } catch (e) {
      if (termRef.current === term) setError(asUserError(e));
    } finally {
      if (termRef.current === term) setStarting(false);
    }
  }, [api, computerId, active]);

  useEffect(() => {
    if (!active || sessionRef.current || starting || error) return;
    void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open once when first shown.
  }, [active, generation]);

  // Output and exit.
  useEffect(() => {
    if (!session) return;
    const offData = api.on('terminal.data', ({ terminalId, data }) => {
      if (terminalId === session.id) termRef.current?.write(data);
    });
    const offExit = api.on('terminal.exit', ({ terminalId, exitCode }) => {
      if (terminalId !== session.id) return;
      sessionRef.current = null;
      setExit(exitCode);
    });
    return () => {
      offData();
      offExit();
    };
  }, [api, session]);

  // Input: raw keystrokes with a TTY; a local line editor without one.
  useEffect(() => {
    const term = termRef.current;
    if (!term || !session) return;
    let line = '';
    let pending = '';
    let scheduled = false;
    const flush = (): void => {
      scheduled = false;
      const data = pending;
      pending = '';
      if (data && sessionRef.current?.id === session.id)
        api.invoke('terminals.write', { terminalId: session.id, data }).catch(() => undefined);
    };
    const send = (data: string): void => {
      pending += data;
      if (!scheduled) {
        scheduled = true;
        requestAnimationFrame(flush);
      }
    };
    const disposable = term.onData((data) => {
      if (session.tty) {
        send(data);
        return;
      }
      for (const char of data) {
        if (char === '\r') {
          term.write('\r\n');
          send(`${line}\n`);
          line = '';
        } else if (char === '\u007f') {
          if (line.length > 0) {
            line = line.slice(0, -1);
            term.write('\b \b');
          }
        } else if (char === '\u0003') {
          term.write('^C\r\n');
          line = '';
          send('\u0003');
        } else if (char >= ' ') {
          line += char;
          term.write(char);
        }
      }
    });
    return () => disposable.dispose();
  }, [api, session]);

  // Fit to the panel; tell the computer the new size, at most every 100 ms.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !active) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const resize = (): void => {
      const term = termRef.current;
      if (!term || host.clientWidth === 0) return;
      fitRef.current?.fit();
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const current = sessionRef.current;
        if (current?.tty)
          api
            .invoke('terminals.resize', {
              terminalId: current.id,
              cols: term.cols,
              rows: term.rows,
            })
            .catch(() => undefined);
      }, 100);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    termRef.current?.focus();
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [active, api]);

  // Close the session when the computer's terminal goes away for good.
  useEffect(
    () => () => {
      const current = sessionRef.current;
      if (current) api.invoke('terminals.close', { terminalId: current.id }).catch(() => undefined);
    },
    [api],
  );

  return (
    <div className="absolute inset-0 flex flex-col" hidden={!active}>
      {session && !session.tty ? (
        <div className="flex shrink-0 items-start gap-2 border-b border-line px-3 py-2 text-xs text-fg-2">
          <Info size={13} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />
          <span>
            A simple terminal: each line runs when you press Enter. Programs that take over the
            screen, like editors, do not work here.
          </span>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        <div
          ref={hostRef}
          className="absolute inset-0"
          role="application"
          aria-label="Terminal"
          data-testid="terminal"
        />
        {error ? (
          <div className="absolute inset-0 flex items-center justify-center bg-rail">
            <ErrorState
              size="sm"
              error={error}
              title="The terminal did not open"
              onRetry={() => {
                setError(null);
                setGeneration((n) => n + 1);
              }}
            />
          </div>
        ) : !session && starting ? (
          <div
            className="absolute inset-0 flex items-center justify-center gap-2 bg-rail text-sm text-fg-2"
            role="status"
          >
            <SquareTerminal size={16} aria-hidden /> Opening a terminal…
          </div>
        ) : null}
      </div>
      {exit !== 'none' ? (
        <div
          className="flex shrink-0 items-center gap-3 border-t border-line px-3 py-2 text-sm text-fg-2"
          role="status"
        >
          <span className="flex-1">
            The session ended{exit !== null ? ` (exit code ${exit})` : ''}.
          </span>
          <Button
            size="sm"
            icon={<RotateCw size={14} aria-hidden />}
            pending={starting}
            onClick={() => void open()}
          >
            New session
          </Button>
        </div>
      ) : null}
    </div>
  );
}
