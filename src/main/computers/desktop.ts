/**
 * A bot's screen: a graphical desktop inside its container computer that the person can watch
 * and take over, and that the bot's own programs with windows (a browser) show on.
 *
 * The desktop is Xfce on a TigerVNC server that listens on a socket file inside the computer,
 * never on a network port: other computers cannot reach it. Kozmo reads and writes that socket
 * through a relay process it runs in the computer, and hands the bytes to the interface, which
 * draws the screen. The desktop and a browser are installed in the computer the first time
 * (they are not part of the bots' shared tools), and again after the computer is reset.
 */
import { KozmoError, describeError, toUserError } from '../../shared/errors';
import type { EventSink } from '../../shared/ipc';
import type { DesktopStatus } from '../../shared/model';
import type { Computer, ComputerProcess } from './computer';

export interface DesktopDeps {
  events: EventSink;
  computer(computerId: string): Computer;
  /** Node inside container computers. */
  node: string;
  newId: () => string;
  log: (message: string) => void;
}

export const DESKTOP_DISPLAY = ':1';
const SOCKET = '/tmp/kozmo-screen.sock';
const INSTALL_TIMEOUT_MS = 20 * 60_000;

const PACKAGES = [
  'tigervnc-standalone-server',
  'xfce4-session',
  'xfwm4',
  'xfce4-panel',
  'xfdesktop4',
  'xfce4-settings',
  'xfce4-terminal',
  'xfce4-appfinder',
  'thunar',
  'dbus-x11',
  'chromium',
  'fonts-dejavu-core',
  'fonts-liberation',
  'fonts-noto-color-emoji',
  'adwaita-icon-theme',
];

/** Exits 0 when everything the desktop needs is in the computer. */
const INSTALLED = 'command -v Xtigervnc startxfce4 dbus-run-session chromium >/dev/null 2>&1';

const INSTALL = [
  'set -e',
  'export DEBIAN_FRONTEND=noninteractive',
  'apt-get update -qq',
  `apt-get install -y -qq --no-install-recommends ${PACKAGES.join(' ')}`,
  // The bot is root in its computer, where Chromium's own sandbox cannot start: the computer
  // is the sandbox.
  'mkdir -p /etc/chromium.d',
  "printf '%s\\n' 'export CHROMIUM_FLAGS=\"$CHROMIUM_FLAGS --no-sandbox --disable-dev-shm-usage --no-first-run\"' > /etc/chromium.d/kozmo",
  'apt-get clean',
].join('\n');

/** Starts the display server in the foreground; it ends with the process. */
const SERVER = [
  `rm -f ${SOCKET} /tmp/.X1-lock /tmp/.X11-unix/X1`,
  `exec Xtigervnc ${DESKTOP_DISPLAY} -rfbunixpath ${SOCKET} -rfbunixmode 0600 -rfbport -1 -localhost=1 -SecurityTypes None -geometry 1280x800 -depth 24 -AlwaysShared -AcceptSetDesktopSize=1 -desktop Kozmo`,
].join('\n');

const SESSION = [
  'cd "$HOME"',
  `export DISPLAY=${DESKTOP_DISPLAY}`,
  'exec dbus-run-session -- startxfce4',
].join('\n');

/** Copies bytes between its standard streams and the screen's socket. */
const RELAY =
  'const s=require("net").connect(process.argv[1]);process.stdin.pipe(s);s.pipe(process.stdout);s.on("error",()=>process.exit(1));s.on("close",()=>process.exit(0));process.stdin.on("end",()=>s.end());';

interface Desktop {
  status: DesktopStatus;
  server: ComputerProcess | null;
  session: ComputerProcess | null;
  starting: Promise<void> | null;
}

interface Viewer {
  computerId: string;
  relay: ComputerProcess;
}

export class DesktopService {
  readonly #deps: DesktopDeps;
  readonly #desktops = new Map<string, Desktop>();
  readonly #viewers = new Map<string, Viewer>();

  constructor(deps: DesktopDeps) {
    this.#deps = deps;
  }

  #desktop(computerId: string): Desktop {
    let desktop = this.#desktops.get(computerId);
    if (!desktop) {
      desktop = {
        status: { computerId, state: 'off', step: null, error: null },
        server: null,
        session: null,
        starting: null,
      };
      this.#desktops.set(computerId, desktop);
    }
    return desktop;
  }

  #set(desktop: Desktop, patch: Partial<Omit<DesktopStatus, 'computerId'>>): DesktopStatus {
    desktop.status = { ...desktop.status, ...patch };
    this.#deps.events.emit('desktop.changed', { status: desktop.status });
    return desktop.status;
  }

  status(computerId: string): DesktopStatus {
    const computer = this.#deps.computer(computerId);
    if (computer.kind !== 'container')
      return { computerId, state: 'unavailable', step: null, error: null };
    const desktop = this.#desktop(computerId);
    // The computer was stopped under a running desktop: it went with it.
    if (desktop.status.state === 'running' && !desktop.server?.running)
      this.#set(desktop, { state: 'off', step: null });
    return desktop.status;
  }

  /** Computers whose screen is on: they are in use, and not stopped for being idle. */
  activeComputers(): string[] {
    return [...this.#desktops]
      .filter(([, d]) => d.status.state !== 'off' && d.status.state !== 'failed')
      .map(([id]) => id);
  }

  /**
   * Turns the screen on. Returns at once; installing and starting are reported through
   * `desktop.changed`.
   */
  start(computerId: string): DesktopStatus {
    const computer = this.#deps.computer(computerId);
    if (computer.kind !== 'container')
      throw new KozmoError(
        'VALIDATION',
        'Only a bot with its own computer has a screen. This bot works on your machine.',
      );
    const desktop = this.#desktop(computerId);
    if (desktop.starting || (desktop.status.state === 'running' && desktop.server?.running))
      return desktop.status;
    this.#set(desktop, { state: 'starting', step: 'Starting the computer', error: null });
    desktop.starting = this.#start(computer, desktop)
      .catch((error: unknown) => {
        this.#deps.log(`The screen of ${computerId} did not start: ${describeError(error)}`);
        desktop.server?.kill();
        desktop.session?.kill();
        this.#set(desktop, { state: 'failed', step: null, error: toUserError(error) });
      })
      .finally(() => {
        desktop.starting = null;
      });
    return desktop.status;
  }

  async #start(computer: Computer, desktop: Desktop): Promise<void> {
    await computer.start();
    const sh = (script: string): { command: string; args: string[] } => ({
      command: '/bin/sh',
      args: ['-c', script],
    });
    const installed = await computer.exec(sh(INSTALLED));
    if (installed.exitCode !== 0) {
      this.#set(desktop, {
        state: 'installing',
        step: 'Installing the desktop and a browser (a few minutes, about 700 MB)',
      });
      const result = await computer.exec(sh(INSTALL), {
        timeoutMs: INSTALL_TIMEOUT_MS,
        maxOutputBytes: 64 * 1024,
      });
      if (result.exitCode !== 0) {
        throw new KozmoError(
          'COMPUTER_UNAVAILABLE',
          result.timedOut
            ? 'Installing the desktop took too long. Check the computer’s internet connection and try again.'
            : 'The desktop could not be installed in this computer. It needs internet access to download it.',
          { detail: result.stderr.slice(-2000) },
        );
      }
    }
    this.#set(desktop, { state: 'starting', step: 'Starting the desktop' });
    const server = await computer.spawn(sh(SERVER));
    desktop.server = server;
    server.stdout.resume();
    server.stderr.resume();
    void server.exited.then(() => {
      if (desktop.server !== server) return;
      desktop.server = null;
      desktop.session?.kill();
      desktop.session = null;
      this.#closeViewers(computer.id);
      if (desktop.status.state === 'running') this.#set(desktop, { state: 'off', step: null });
    });
    // The socket appears once the display server is ready.
    const deadline = Date.now() + 20_000;
    for (;;) {
      if (!server.running)
        throw new KozmoError('COMPUTER_UNAVAILABLE', 'The display did not start in this computer.');
      const ready = await computer.exec(sh(`test -S ${SOCKET}`));
      if (ready.exitCode === 0) break;
      if (Date.now() > deadline)
        throw new KozmoError('COMPUTER_UNAVAILABLE', 'The display took too long to start.');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const session = await computer.spawn(sh(SESSION));
    desktop.session = session;
    session.stdout.resume();
    session.stderr.resume();
    this.#set(desktop, { state: 'running', step: null, error: null });
  }

  stop(computerId: string): DesktopStatus {
    const desktop = this.#desktop(computerId);
    this.#closeViewers(computerId);
    desktop.session?.kill();
    desktop.session = null;
    const server = desktop.server;
    desktop.server = null;
    server?.kill();
    return this.#set(desktop, { state: 'off', step: null, error: null });
  }

  /** Forgets a computer that was deleted. */
  forget(computerId: string): void {
    this.#closeViewers(computerId);
    const desktop = this.#desktops.get(computerId);
    desktop?.session?.kill();
    desktop?.server?.kill();
    this.#desktops.delete(computerId);
  }

  // --- Watching and controlling ----------------------------------------------------------------

  /** Opens a connection to the screen. Its bytes arrive as `desktop.data` events, in base64. */
  async connect(computerId: string): Promise<{ connectionId: string }> {
    const desktop = this.#desktop(computerId);
    if (desktop.status.state !== 'running' || !desktop.server?.running)
      throw new KozmoError('VALIDATION', 'The screen of this computer is off.');
    const computer = this.#deps.computer(computerId);
    const relay = await computer.spawn({ command: this.#deps.node, args: ['-e', RELAY, SOCKET] });
    const connectionId = this.#deps.newId();
    this.#viewers.set(connectionId, { computerId, relay });
    relay.stdout.on('data', (chunk: Buffer) => {
      this.#deps.events.emit('desktop.data', { connectionId, data: chunk.toString('base64') });
    });
    relay.stderr.resume();
    void relay.exited.then(() => {
      if (this.#viewers.delete(connectionId))
        this.#deps.events.emit('desktop.closed', { connectionId });
    });
    return { connectionId };
  }

  /** What the person does on the screen (keys, pointer), as the protocol's bytes in base64. */
  send(connectionId: string, data: string): void {
    const viewer = this.#viewers.get(connectionId);
    if (!viewer?.relay.running) throw new KozmoError('NOT_FOUND', 'This screen was closed.');
    viewer.relay.stdin.write(Buffer.from(data, 'base64'));
  }

  disconnect(connectionId: string): void {
    const viewer = this.#viewers.get(connectionId);
    if (!viewer) return;
    this.#viewers.delete(connectionId);
    viewer.relay.kill();
    this.#deps.events.emit('desktop.closed', { connectionId });
  }

  #closeViewers(computerId: string): void {
    for (const [connectionId, viewer] of [...this.#viewers]) {
      if (viewer.computerId === computerId) this.disconnect(connectionId);
    }
  }

  shutdown(): void {
    for (const connectionId of [...this.#viewers.keys()]) this.disconnect(connectionId);
    for (const desktop of this.#desktops.values()) {
      desktop.session?.kill();
      desktop.server?.kill();
    }
    this.#desktops.clear();
  }
}
