import type RFB from '@novnc/novnc/lib/rfb';
import type { RfbChannel } from '@novnc/novnc/lib/rfb';
import * as rfbModule from '@novnc/novnc/lib/rfb';
import {
  Eye,
  Maximize2,
  Minimize2,
  MonitorOff,
  MonitorPlay,
  MousePointerClick,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { KozmoApi } from '../../../shared/api';
import type { UserError } from '../../../shared/errors';
import type { Computer, DesktopStatus } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { cx } from '../../lib/format';
import { useApi } from '../../store/store';
import { useUi } from '../../store/ui';
import { Button, IconButton, Spinner } from '../primitives/Button';
import { Callout, EmptyState } from '../primitives/States';

/**
 * The client's class. The package is CommonJS: depending on how it was bundled, the class is
 * the module's default export or the default export of that.
 */
const RfbClient = ((): typeof RFB => {
  let candidate: unknown = rfbModule;
  for (let depth = 0; depth < 3 && typeof candidate !== 'function'; depth++)
    candidate = (candidate as { default?: unknown } | null)?.default;
  if (typeof candidate !== 'function') throw new Error('The screen viewer did not load.');
  return candidate as typeof RFB;
})();

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): ArrayBuffer {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * The screen's bytes between the drawing client and Kozmo's core, shaped like the WebSocket
 * the client expects. Nothing here touches the network: the core relays to a socket inside the
 * bot's computer.
 */
class ScreenChannel implements RfbChannel {
  binaryType = 'arraybuffer';
  protocol = '';
  readyState: number = WebSocket.CONNECTING;
  onopen: RfbChannel['onopen'] = null;
  onmessage: RfbChannel['onmessage'] = null;
  onclose: RfbChannel['onclose'] = null;
  onerror: RfbChannel['onerror'] = null;
  #connectionId: string | null = null;
  readonly #api: KozmoApi;
  readonly #stop: (() => void)[] = [];
  /** Sends leave in order, one call at a time. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(api: KozmoApi, computerId: string) {
    this.#api = api;
    // What arrives before the connection's id is known belongs to it all the same.
    let early: { connectionId: string; data: string }[] | null = [];
    this.#stop.push(
      api.on('desktop.data', (event) => {
        if (early) early.push(event);
        else if (event.connectionId === this.#connectionId)
          this.onmessage?.({ data: fromBase64(event.data) });
      }),
      api.on('desktop.closed', ({ connectionId }) => {
        if (connectionId === this.#connectionId) this.#closed(true);
      }),
    );
    api
      .invoke('computers.desktop.connect', { computerId })
      .then(({ connectionId }) => {
        if (this.readyState !== WebSocket.CONNECTING) {
          // Closed while it opened: nobody will read it.
          api.invoke('computers.desktop.disconnect', { connectionId }).catch(() => undefined);
          return;
        }
        this.#connectionId = connectionId;
        this.readyState = WebSocket.OPEN;
        this.onopen?.({});
        for (const event of early ?? [])
          if (event.connectionId === connectionId)
            this.onmessage?.({ data: fromBase64(event.data) });
        early = null;
      })
      .catch((error: unknown) => {
        early = null;
        this.onerror?.(error);
        this.#closed(false);
      });
  }

  send(data: ArrayBuffer | ArrayBufferView): void {
    const connectionId = this.#connectionId;
    if (connectionId === null || this.readyState !== WebSocket.OPEN) return;
    // The client reuses its buffer: the bytes are copied before this call returns.
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
      : new Uint8Array(data).slice();
    const text = toBase64(bytes);
    this.#queue = this.#queue.then(() =>
      this.#api
        .invoke('computers.desktop.send', { connectionId, data: text })
        .catch(() => undefined),
    );
  }

  close(): void {
    const connectionId = this.#connectionId;
    if (connectionId !== null)
      this.#api.invoke('computers.desktop.disconnect', { connectionId }).catch(() => undefined);
    this.#closed(true);
  }

  #closed(clean: boolean): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    for (const stop of this.#stop.splice(0)) stop();
    this.onclose?.({ code: clean ? 1000 : 1006, reason: '', wasClean: clean });
  }
}

/**
 * The computer's screen: a desktop the person watches and, when they choose to, controls with
 * their own pointer and keyboard. Only bots with their own computer have one.
 */
export default function ScreenTab({
  computer,
  botName,
  active,
}: {
  computer: Computer;
  botName: string;
  active: boolean;
}) {
  const api = useApi();
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [control, setControl] = useState(false);
  const full = useUi((s) => s.screenFull);
  const setFull = useUi((s) => s.setScreenFull);
  const [lost, setLost] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const holder = useRef<HTMLDivElement>(null);
  const client = useRef<RFB | null>(null);
  const computerId = computer.id;

  useEffect(() => {
    let live = true;
    api
      .invoke('computers.desktop.status', { computerId })
      .then((next) => {
        if (live) setStatus(next);
      })
      .catch((e: unknown) => {
        if (live) setError(asUserError(e));
      });
    const off = api.on('desktop.changed', ({ status: next }) => {
      if (next.computerId === computerId) setStatus(next);
    });
    return () => {
      live = false;
      off();
    };
  }, [api, computerId]);

  const running = status?.state === 'running';

  // The screen is drawn only while it is looked at.
  useEffect(() => {
    const target = holder.current;
    if (!running || !active || !target) return;
    const rfb = new RfbClient(target, new ScreenChannel(api, computerId), { shared: true });
    rfb.scaleViewport = true;
    rfb.focusOnClick = true;
    rfb.background = 'transparent';
    client.current = rfb;
    const onLost = (): void => setLost(true);
    rfb.addEventListener('disconnect', onLost);
    return () => {
      rfb.removeEventListener('disconnect', onLost);
      client.current = null;
      try {
        rfb.disconnect();
      } catch {
        // Already disconnected.
      }
      target.replaceChildren();
    };
  }, [api, computerId, running, active, attempt]);

  // Watching: the picture ignores the pointer and the keyboard. In control: they go to the screen.
  useEffect(() => {
    const rfb = client.current;
    if (!rfb) return;
    if (control) rfb.focus();
    else rfb.blur();
  }, [control, running, active, attempt]);

  // In the whole window the desktop takes the window's size; in the panel it is scaled to fit,
  // so its text stays a readable size once enlarged.
  useEffect(() => {
    const rfb = client.current;
    if (rfb) rfb.resizeSession = full;
  }, [full, running, active, attempt]);

  // Leaving the screen (another tab, another bot, the panel closed) gives the window back.
  useEffect(() => () => setFull(false), [setFull]);

  // Escape leaves the full window, but only when the person is not typing into the screen.
  useEffect(() => {
    if (!full) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !control) setFull(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full, control, setFull]);

  const call = useCallback(
    (name: 'computers.desktop.start' | 'computers.desktop.stop') => {
      setError(null);
      api
        .invoke(name, { computerId })
        .then(setStatus)
        .catch((e: unknown) => setError(asUserError(e)));
    },
    [api, computerId],
  );

  if (computer.kind === 'local' || status?.state === 'unavailable')
    return (
      <EmptyState icon={<MonitorOff size={22} aria-hidden />} title="No separate screen" size="sm">
        {botName} works directly on this machine, so its screen is yours. Give a bot its own
        computer to watch and control a screen of its own.
      </EmptyState>
    );

  if (!running)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
        {error || status?.state === 'failed' ? (
          <Callout tone="danger" title="The screen did not start">
            {(error ?? status?.error)?.message ?? 'Try again.'}
          </Callout>
        ) : null}
        {status?.state === 'installing' || status?.state === 'starting' ? (
          <div className="flex flex-col items-center gap-3" role="status">
            <Spinner size={22} />
            <span className="max-w-[320px] text-sm text-fg-2">{status.step ?? 'Starting…'}</span>
          </div>
        ) : (
          <>
            <span className="flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-text">
              <MonitorPlay size={24} aria-hidden />
            </span>
            <div className="flex flex-col gap-1">
              <span className="text-base font-semibold text-fg">{botName}’s screen</span>
              <p className="max-w-[340px] text-sm text-fg-2">
                A desktop with a browser inside {botName}’s computer. Watch what {botName} does
                there, or take the pointer and the keyboard yourself, for example to sign in to a
                site for it.
              </p>
            </div>
            <Button
              variant="primary"
              icon={<MonitorPlay size={15} aria-hidden />}
              disabled={status === null}
              onClick={() => call('computers.desktop.start')}
              data-testid="screen-start"
            >
              Turn the screen on
            </Button>
            <p className="max-w-[340px] text-xs text-fg-3">
              The first time, Kozmo installs the desktop in the computer: a few minutes and about
              700 MB.
            </p>
          </>
        )}
      </div>
    );

  return (
    <div
      className={cx('flex min-h-0 flex-col bg-rail', full ? 'absolute inset-0 z-10' : 'h-full')}
      data-testid="screen"
      data-control={control}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line bg-bg px-3 py-1.5">
        <Button
          size="sm"
          variant={control ? 'primary' : 'secondary'}
          icon={
            control ? <MousePointerClick size={14} aria-hidden /> : <Eye size={14} aria-hidden />
          }
          aria-pressed={control}
          onClick={() => setControl((on) => !on)}
        >
          {control ? 'You are in control' : 'Take control'}
        </Button>
        <span className="min-w-0 flex-1 truncate text-xs text-fg-2">
          {control
            ? `Your pointer and keyboard act on ${botName}’s screen. Click the button to give them back.`
            : `Watching ${botName}’s screen.`}
        </span>
        <IconButton
          label={full ? 'Back to the panel' : 'Full window'}
          size="sm"
          onClick={() => setFull(!full)}
        >
          {full ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />}
        </IconButton>
        <Button size="sm" variant="ghost" onClick={() => call('computers.desktop.stop')}>
          Turn off
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={holder}
          className={cx('absolute inset-0', control ? '' : 'pointer-events-none')}
          aria-label={`${botName}’s screen`}
          role="application"
        />
        {lost ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-rail/90 text-center">
            <span className="text-sm text-fg-2">The picture was lost.</span>
            <Button
              size="sm"
              onClick={() => {
                setLost(false);
                setAttempt((n) => n + 1);
              }}
            >
              Show it again
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
