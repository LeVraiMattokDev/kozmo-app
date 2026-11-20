import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { KozmoError, describeError, toUserError } from '../../shared/errors';
import type { EventSink } from '../../shared/ipc';
import type {
  Bot,
  Command,
  Connection,
  CredentialDelivery,
  ProviderManifest,
  SignInMethod,
  SignInSession,
} from '../../shared/model';
import type { AgentPreparation } from '../agents/manager';
import type { Computer, ComputerTerminal } from '../computers/computer';
import { execToCompletion, openTtyTerminal } from '../computers/container/exec';
import {
  AUTH_MOUNT_ROOT,
  HOME,
  type EngineNames,
  type ResourceLimits,
} from '../computers/container/spec';
import type { ToolsVolume } from '../computers/container/tools';
import { TransientContainer, withTransientContainer } from '../computers/container/transient';
import type { EngineService } from '../computers/engine/service';
import { toKozmoError } from '../computers/engine/errors';
import type { ComputerRegistry } from '../computers/registry';
import { apiKeyVariable, signInSpec, substitute, type ProviderRegistry } from '../providers';
import type { Store } from '../storage/store';
import { SignInFlow, TokenRedactor, stripAnsi, type FlowEvent } from './flow';

export interface Secrets {
  isAvailable(): Promise<boolean>;
  encrypt(text: string): Promise<Uint8Array>;
  decrypt(data: Uint8Array): Promise<string>;
}

export interface ConnectionServiceDeps {
  store: Store;
  providers: ProviderRegistry;
  events: EventSink;
  secrets: Secrets;
  engine: EngineService;
  tools: ToolsVolume;
  names: EngineNames;
  instanceId: string;
  limits: ResourceLimits;
  computers: ComputerRegistry;
  /** Ends the agents of every bot of a provider (its credential changed or was removed). */
  closeProviderAgents: (providerId: string) => Promise<void>;
  /** Runs a provider's sign-in check on this machine; resolves whether it exited 0. */
  runLocalCheck: (command: Command) => Promise<boolean>;
  /** Electron's (or Node's) executable and the fake agent, for local computers. */
  nodeExecutable: string;
  fakeAgentPath: string;
  newId: () => string;
  now: () => number;
  log: (message: string) => void;
}

/** Where a provider's auth volume is mounted in its bots' computers. */
export function authDir(providerId: string): string {
  return `${AUTH_MOUNT_ROOT}/${providerId}`;
}

const SIGN_IN_TIMEOUT_MS = 20 * 60_000;
/**
 * The terminal of a guided sign-in is never shown, so it is made wide: the program then prints
 * its link and its token on one line instead of cutting them at the window's width.
 */
const GUIDED_TERMINAL = { cols: 1000, rows: 50 };
/** After typing a pasted code, how long before Enter is pressed (programs read them apart). */
const SUBMIT_ENTER_DELAY_MS = 250;

/**
 * Agents save a renewed credential by writing a new file over the old one, which replaces
 * Kozmo's link to the shared copy with a file of the bot's own. This keeps that file when it is
 * the newer credential (it becomes the shared one) and puts the link back.
 * Arguments: the file in the home, the shared file.
 */
export const KEEP_SHARED_CREDENTIAL = [
  'f="$1"; t="$2"',
  'if [ -f "$f" ] && [ ! -L "$f" ]; then',
  '  if [ -s "$f" ] && { [ ! -e "$t" ] || [ "$f" -nt "$t" ]; }; then',
  '    cp -p "$f" "$t.kozmo-new" && mv -f "$t.kozmo-new" "$t" || exit 1',
  '  fi',
  '  rm -f "$f"',
  'fi',
  'mkdir -p "$(dirname "$f")" && { [ "$(readlink "$f")" = "$t" ] || ln -sfn "$t" "$f"; }',
].join('\n');
const FILE_POLL_MS = 1500;
/** Largest credential file Kozmo keeps in the keychain. */
const MAX_CREDENTIAL_FILE_BYTES = 64 * 1024;

interface LiveSignIn {
  session: SignInSession;
  flow: SignInFlow;
  manifest: ProviderManifest;
  container: TransientContainer | null;
  terminal: ComputerTerminal | null;
  size: { cols: number; rows: number };
  timers: NodeJS.Timeout[];
  /** Automatic answers not given yet. */
  answers: { pattern: RegExp; input: string }[];
  /** What the program printed, as text, for matching its questions. */
  seen: string;
  done: Promise<void>;
}

/**
 * Connections: how each provider's sign-in reaches its bots, kept per provider.
 *
 * - API keys and Claude's subscription token are encrypted with the OS keychain and given to
 *   each agent process in its environment, never written to disk in a computer.
 * - Codex, OpenCode and Pi keep one credential file per provider in an auth volume that every
 *   bot of that provider mounts; the bot's own copy is a symlink to it.
 * - Gemini CLI's credential file is kept in the keychain and copied into each bot's home.
 * - Local computers use what the provider's program on this machine is signed in to; Kozmo never
 *   reads the person's own credential files.
 */
export class ConnectionService {
  readonly #deps: ConnectionServiceDeps;
  readonly #signIns = new Map<string, LiveSignIn>();

  constructor(deps: ConnectionServiceDeps) {
    this.#deps = deps;
  }

  // --- Records ---------------------------------------------------------------------------------

  #default(manifest: ProviderManifest): Connection {
    const onlyLocal = manifest.signIn.every((s) => s.method === 'local-login' && s.check === null);
    return {
      providerId: manifest.id,
      state: onlyLocal ? 'connected' : 'disconnected',
      method: onlyLocal ? 'local-login' : null,
      detail: null,
      error: null,
      checkedAt: null,
      verified: false,
      verifiedAt: null,
    };
  }

  get(providerId: string): Connection {
    const manifest = this.#deps.providers.get(providerId);
    return this.#deps.store.getConnection(providerId) ?? this.#default(manifest);
  }

  list(): Connection[] {
    return this.#deps.providers.list().map((m) => this.get(m.id));
  }

  #save(connection: Connection): Connection {
    this.#deps.store.saveConnection(connection);
    this.#deps.events.emit('connection.changed', { connection });
    return connection;
  }

  async #encrypt(text: string): Promise<Uint8Array> {
    if (!(await this.#deps.secrets.isAvailable()))
      throw new KozmoError('SECURE_STORAGE_UNAVAILABLE');
    return this.#deps.secrets.encrypt(text);
  }

  async #secret(providerId: string): Promise<string | null> {
    const stored = this.#deps.store.getSecret(providerId);
    if (!stored) return null;
    if (!(await this.#deps.secrets.isAvailable()))
      throw new KozmoError('SECURE_STORAGE_UNAVAILABLE');
    return this.#deps.secrets.decrypt(stored);
  }

  /** Stores a secret and the connection that goes with it, in one transaction. */
  #store(providerId: string, method: SignInMethod, encrypted: Uint8Array | null): Connection {
    const { store } = this.#deps;
    return store.transaction(() => {
      const connection = this.#save({
        providerId,
        state: 'connected',
        method,
        detail: null,
        error: null,
        checkedAt: this.#deps.now(),
        verified: false,
        verifiedAt: null,
      });
      store.setSecret(providerId, encrypted);
      return connection;
    });
  }

  async setApiKey(providerId: string, apiKey: string): Promise<Connection> {
    const manifest = this.#deps.providers.get(providerId);
    if (!signInSpec(manifest, 'api-key')) {
      throw new KozmoError('VALIDATION', `${manifest.name} does not use an API key.`);
    }
    const encrypted = await this.#encrypt(apiKey);
    await this.#deps.closeProviderAgents(providerId);
    return this.#store(providerId, 'api-key', encrypted);
  }

  async setSubscriptionToken(providerId: string, token: string): Promise<Connection> {
    const manifest = this.#deps.providers.get(providerId);
    const spec = signInSpec(manifest, 'subscription');
    if (spec?.delivery.kind !== 'env' || !spec.tokenPattern) {
      throw new KozmoError('VALIDATION', `${manifest.name} does not sign in with a token.`);
    }
    if (!new RegExp(`^(?:${spec.tokenPattern})$`).test(token)) {
      throw new KozmoError('VALIDATION', `That does not look like a ${manifest.name} token.`);
    }
    const encrypted = await this.#encrypt(token);
    await this.#deps.closeProviderAgents(providerId);
    return this.#store(providerId, 'subscription', encrypted);
  }

  /** Marks the connection verified after a bot's request succeeded with it. */
  markVerified(providerId: string): void {
    const current = this.get(providerId);
    if (current.state !== 'connected' || current.verified || current.method === null) return;
    const now = this.#deps.now();
    this.#save({ ...current, verified: true, verifiedAt: now, error: null });
  }

  /**
   * Says honestly what Kozmo knows: whether a credential is in place. No agent can check a
   * credential without using it, so `verified` only becomes true after a successful turn.
   */
  async check(providerId: string): Promise<Connection> {
    const manifest = this.#deps.providers.get(providerId);
    const current = this.get(providerId);
    const now = this.#deps.now();
    if (current.method === 'api-key' || current.method === 'subscription') {
      const spec = signInSpec(manifest, 'subscription');
      let present: boolean;
      try {
        if (current.method === 'subscription' && spec?.delivery.kind === 'shared-file') {
          this.#save({ ...current, state: 'checking' });
          present = await this.#sharedFilePresent(manifest, spec.delivery.file);
        } else {
          present = (await this.#secret(providerId)) !== null;
        }
      } catch (error) {
        const kozmo = toKozmoError(error);
        return this.#save({
          ...current,
          state: 'error',
          error: kozmo.toUserError(),
          checkedAt: now,
        });
      }
      return this.#save(
        present
          ? { ...current, state: 'connected', error: null, checkedAt: now }
          : {
              ...this.#default(manifest),
              error: new KozmoError('NOT_SIGNED_IN', manifest.notSignedInHint).toUserError(),
              checkedAt: now,
            },
      );
    }
    const local = signInSpec(manifest, 'local-login');
    if (local) {
      if (local.check === null) return this.#save({ ...this.#default(manifest), checkedAt: now });
      if (manifest.computerKinds.includes('local')) {
        const setup = this.#deps.providers.localSetup(manifest);
        if (setup && !setup.found) {
          return this.#save({
            ...this.#default(manifest),
            error: new KozmoError(
              'PROVIDER_UNAVAILABLE',
              `${manifest.name} is not installed on this machine. ${setup.installHint ?? ''}`.trim(),
            ).toUserError(),
            checkedAt: now,
          });
        }
      }
      this.#save({ ...current, state: 'checking' });
      const ok = await this.#deps.runLocalCheck(local.check).catch(() => false);
      return this.#save({
        providerId,
        state: ok ? 'connected' : 'disconnected',
        method: ok ? 'local-login' : null,
        detail: ok ? 'Signed in on this machine' : null,
        error: ok
          ? null
          : new KozmoError(
              'NOT_SIGNED_IN',
              `${manifest.name} is not signed in on this machine. Sign in with it once, then check again.`,
            ).toUserError(),
        checkedAt: now,
        verified: current.verified && ok,
        verifiedAt: ok ? current.verifiedAt : null,
      });
    }
    return current;
  }

  /** Forgets the credential everywhere: keychain, auth volume, and copies in bots' homes. */
  async disconnect(providerId: string): Promise<Connection> {
    const manifest = this.#deps.providers.get(providerId);
    await this.#deps.closeProviderAgents(providerId);
    const spec = signInSpec(manifest, 'subscription');
    this.#deps.store.transaction(() => {
      this.#deps.store.saveConnection({ ...this.get(providerId) });
      this.#deps.store.setSecret(providerId, null);
    });
    if (spec && (spec.delivery.kind === 'shared-file' || spec.delivery.kind === 'copied-file')) {
      try {
        await this.#removeCredentialFiles(manifest, spec.delivery);
      } catch (error) {
        this.#deps.log(
          `Could not remove ${manifest.name} credential files: ${describeError(error)}`,
        );
        // The keychain copy is gone; files are removed again before any agent starts.
      }
    }
    return this.#save({ ...this.#default(manifest), checkedAt: this.#deps.now() });
  }

  async #sharedFilePresent(manifest: ProviderManifest, file: string): Promise<boolean> {
    const connection = await this.#deps.engine.connect();
    const volume = this.#deps.names.auth(manifest.id);
    if (!(await connection.client.volumeExists(volume))) return false;
    await this.#deps.tools.ensure(connection, () => undefined);
    return withTransientContainer(
      connection,
      this.#transientOptions('helper', [{ volume, target: authDir(manifest.id) }]),
      async (c) => {
        const result = await execToCompletion(c.target, {
          command: 'test',
          args: ['-s', `${authDir(manifest.id)}/${path.posix.basename(file)}`],
          env: {},
          cwd: '/',
        });
        return result.exitCode === 0;
      },
    );
  }

  async #removeCredentialFiles(
    manifest: ProviderManifest,
    delivery: Extract<CredentialDelivery, { kind: 'shared-file' | 'copied-file' }>,
  ): Promise<void> {
    // Not only the engine Kozmo is using now: one it can reach (files left behind are also
    // removed before any agent of this provider starts).
    const connection =
      this.#deps.engine.current() ?? (await this.#deps.engine.connect().catch(() => null));
    if (!connection) return;
    if (delivery.kind === 'shared-file') {
      const volume = this.#deps.names.auth(manifest.id);
      if (!(await connection.client.volumeExists(volume))) return;
      await withTransientContainer(
        connection,
        this.#transientOptions('helper', [{ volume, target: authDir(manifest.id) }]),
        async (c) => {
          await execToCompletion(c.target, {
            command: '/bin/sh',
            args: ['-c', `rm -rf ${authDir(manifest.id)}/* ${authDir(manifest.id)}/.[!.]*`],
            env: {},
            cwd: '/',
          });
        },
      );
      return;
    }
    // Copied files: remove them from every bot of this provider, running or not.
    const bots = this.#deps.store.listBots(true).filter((b) => b.providerId === manifest.id);
    for (const bot of bots) await this.#removeFromHome(bot.computerId, delivery.file);
  }

  /** Removes a file from a container computer's home, running or not. */
  async #removeFromHome(computerId: string, file: string): Promise<void> {
    const record = this.#deps.computers.record(computerId);
    if (record.kind !== 'container') return;
    const computer = this.#deps.computers.get(record.id);
    if (computer.state() === 'running') {
      await computer.exec({ command: 'rm', args: ['-f', `${HOME}/${file}`] });
      return;
    }
    const connection = await this.#deps.engine.connect();
    const home = this.#deps.names.home(record.id);
    if (!(await connection.client.volumeExists(home))) return;
    await withTransientContainer(
      connection,
      this.#transientOptions('helper', [{ volume: home, target: HOME }]),
      async (c) => {
        await execToCompletion(c.target, {
          command: 'rm',
          args: ['-f', `${HOME}/${file}`],
          env: {},
          cwd: '/',
        });
      },
    );
  }

  /**
   * A bot leaves a provider: the sign-in Kozmo put in its computer for that provider (a copied
   * credential, or the link to the provider's shared one) is removed, so the next provider's
   * agent never finds it. The caller stops the computer, so it is recreated without the old
   * provider's auth volume.
   */
  async forgetBotCredentials(providerId: string, computerId: string): Promise<void> {
    const delivery = signInSpec(this.#deps.providers.get(providerId), 'subscription')?.delivery;
    if (delivery?.kind !== 'copied-file' && delivery?.kind !== 'shared-file') return;
    const record = this.#deps.computers.record(computerId);
    if (record.kind !== 'container' || record.state === 'missing') return;
    await this.#removeFromHome(computerId, delivery.file);
  }

  #transientOptions(
    role: 'helper' | 'signin',
    volumes: { volume: string; target: string }[],
  ): Parameters<typeof withTransientContainer>[1] {
    return {
      names: this.#deps.names,
      role,
      image: this.#deps.tools.baseImage,
      instanceId: this.#deps.instanceId,
      toolsReadOnly: true,
      useTini: true,
      volumes,
      limits: this.#deps.limits,
      log: this.#deps.log,
    };
  }

  // --- Agents ----------------------------------------------------------------------------------

  /**
   * Puts the bot's credential in place in its computer and returns its agent's environment. Only
   * this provider's credential is ever given to its agent.
   */
  async prepareAgent(bot: Bot, computer: Computer): Promise<AgentPreparation> {
    const manifest = this.#deps.providers.get(bot.providerId);
    const container = computer.kind === 'container';
    const variables = {
      node: container ? '/opt/kozmo/bin/node' : this.#deps.nodeExecutable,
      fakeAgent: this.#deps.fakeAgentPath,
      authDir: authDir(manifest.id),
    };
    if (manifest.id === 'fake' && container) {
      // The fake agent is a single script: copy it into the computer.
      const target = `${HOME}/.kozmo/fake-agent.mjs`;
      await computer.files.write(target, await readFile(this.#deps.fakeAgentPath));
      variables.fakeAgent = target;
    }
    const connection = this.get(bot.providerId);
    const env: Record<string, string> = {};
    let authenticateWithApiKey = false;
    const subscription = signInSpec(manifest, 'subscription');
    if (connection.method === 'api-key') {
      const key = await this.#secret(manifest.id);
      const variable = key === null ? null : apiKeyVariable(manifest, key);
      if (key !== null && variable !== null) {
        env[variable] = key;
        authenticateWithApiKey = true;
      }
    } else if (connection.method === 'subscription' && subscription) {
      const delivery = subscription.delivery;
      if (delivery.kind === 'env') {
        const token = await this.#secret(manifest.id);
        if (token !== null) env[delivery.variable] = token;
      } else if (container && delivery.kind === 'shared-file') {
        await this.#linkSharedFile(computer, manifest, delivery.file);
      } else if (container && delivery.kind === 'copied-file') {
        const content = await this.#secret(manifest.id);
        if (content !== null) await this.#copyFile(computer, delivery, content);
      }
    }
    // A copied credential left from an earlier connection must not outlive it.
    if (
      container &&
      subscription?.delivery.kind === 'copied-file' &&
      connection.method !== 'subscription'
    ) {
      await computer.exec({ command: 'rm', args: ['-f', `${HOME}/${subscription.delivery.file}`] });
    }
    // Neither must a shared one that disconnect could not delete (the engine was away then).
    // A sign-in that is writing it right now is left alone.
    if (
      container &&
      subscription?.delivery.kind === 'shared-file' &&
      connection.method === null &&
      !this.#signingIn(manifest.id)
    ) {
      await computer.exec({
        command: 'rm',
        args: [
          '-f',
          `${HOME}/${subscription.delivery.file}`,
          `${authDir(manifest.id)}/${path.posix.basename(subscription.delivery.file)}`,
        ],
      });
    }
    return { variables, env, authenticateWithApiKey };
  }

  /**
   * After a turn: when the bot's agent renewed its credential, the new one becomes the shared
   * one at once, so the provider's other bots never sign in with the one it replaced.
   */
  async keepRenewedCredential(bot: Bot, computer: Computer): Promise<void> {
    if (computer.kind !== 'container' || computer.state() !== 'running') return;
    if (this.get(bot.providerId).method !== 'subscription') return;
    const manifest = this.#deps.providers.get(bot.providerId);
    const delivery = signInSpec(manifest, 'subscription')?.delivery;
    if (delivery?.kind !== 'shared-file') return;
    await this.#linkSharedFile(computer, manifest, delivery.file);
  }

  #signingIn(providerId: string): boolean {
    for (const live of this.#signIns.values())
      if (live.session.providerId === providerId && !live.flow.finished) return true;
    return false;
  }

  async #linkSharedFile(
    computer: Computer,
    manifest: ProviderManifest,
    file: string,
  ): Promise<void> {
    const link = `${HOME}/${file}`;
    const target = `${authDir(manifest.id)}/${path.posix.basename(file)}`;
    const result = await computer.exec({
      command: '/bin/sh',
      args: ['-c', KEEP_SHARED_CREDENTIAL, 'kozmo-link', link, target],
    });
    if (result.exitCode !== 0) {
      throw new KozmoError(
        'AGENT_START_FAILED',
        `Kozmo could not give ${manifest.name} its sign-in.`,
        { detail: result.stderr },
      );
    }
  }

  async #copyFile(
    computer: Computer,
    delivery: Extract<CredentialDelivery, { kind: 'copied-file' }>,
    content: string,
  ): Promise<void> {
    const file = `${HOME}/${delivery.file}`;
    await computer.files.write(file, content);
    await computer.exec({ command: 'chmod', args: ['600', file] });
    if (delivery.settings) {
      const settingsPath = `${HOME}/${delivery.settings.file}`;
      let current: Record<string, unknown> = {};
      try {
        const read = await computer.files.read(settingsPath, { maxBytes: 1024 * 1024 });
        const parsed: unknown = JSON.parse(Buffer.from(read.data).toString('utf8'));
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
          current = parsed as Record<string, unknown>;
      } catch (error) {
        if (
          !(error instanceof KozmoError && error.code === 'FILE_NOT_FOUND') &&
          !(error instanceof SyntaxError)
        )
          throw error;
      }
      await computer.files.write(
        settingsPath,
        `${JSON.stringify(deepMerge(current, delivery.settings.merge), null, 2)}\n`,
      );
    }
  }

  // --- Interactive sign-in ---------------------------------------------------------------------

  #emitSession(live: LiveSignIn): void {
    this.#deps.events.emit('signIn.changed', { session: live.session });
  }

  #output(live: LiveSignIn, data: string): void {
    this.#deps.events.emit('signIn.output', { signInId: live.session.id, data });
  }

  /**
   * Starts the provider's own sign-in program in a short-lived container with a terminal. Its
   * output arrives as `signIn.output`; the person's keystrokes go through `input`. Nothing stays
   * behind: the container is removed whatever the outcome.
   */
  startSignIn(
    providerId: string,
    method: SignInMethod,
    size: { cols: number; rows: number },
  ): SignInSession {
    const manifest = this.#deps.providers.get(providerId);
    if (!manifest.signIn.some((s) => s.method === method)) {
      throw new KozmoError('VALIDATION', `${manifest.name} does not offer this way to sign in.`);
    }
    const spec = signInSpec(manifest, 'subscription');
    if (method !== 'subscription' || !spec) {
      throw new KozmoError(
        'VALIDATION',
        method === 'api-key'
          ? 'Paste the API key instead.'
          : `Sign in with ${manifest.name} on this machine itself, then check the connection.`,
      );
    }
    for (const other of this.#signIns.values()) {
      if (other.session.providerId === providerId && !other.flow.finished) {
        throw new KozmoError('VALIDATION', `A sign-in to ${manifest.name} is already running.`);
      }
    }
    const session: SignInSession = {
      id: this.#deps.newId(),
      providerId,
      method,
      state: 'running',
      error: null,
      link: null,
      userCode: null,
      instructions: spec.instructions,
      guide: spec.guide,
    };
    const live: LiveSignIn = {
      session,
      flow: new SignInFlow(spec.completion, spec.tokenPattern, spec.failurePattern),
      manifest,
      container: null,
      terminal: null,
      size: spec.guide === 'terminal' ? size : GUIDED_TERMINAL,
      timers: [],
      answers: spec.autoAnswers.map((a) => ({ pattern: new RegExp(a.pattern), input: a.input })),
      seen: '',
      done: Promise.resolve(),
    };
    this.#signIns.set(session.id, live);
    live.done = this.#runSignIn(live, spec).catch((error: unknown) => {
      this.#deps.log(`Sign-in to ${manifest.name} failed: ${describeError(error)}`);
      this.#apply(live, live.flow.fail(toKozmoError(error).message));
    });
    return session;
  }

  async #runSignIn(
    live: LiveSignIn,
    spec: NonNullable<ReturnType<typeof signInSpec<'subscription'>>>,
  ): Promise<void> {
    const { manifest } = live;
    this.#output(live, 'Preparing a sign-in computer…\r\n');
    const connection = await this.#deps.engine.connect();
    await this.#deps.tools.ensure(connection, (p) => {
      if (!live.flow.finished) this.#output(live, `${p.label}\r\n`);
    });
    if (live.flow.finished) return;
    const volumes =
      spec.delivery.kind === 'shared-file'
        ? [{ volume: this.#deps.names.auth(manifest.id), target: authDir(manifest.id) }]
        : [];
    for (const v of volumes)
      await connection.client.createVolume(v.volume, this.#deps.names.labels('auth'));
    const container = await TransientContainer.start(
      connection,
      this.#transientOptions('signin', volumes),
    );
    live.container = container;
    if (isOver(live.flow)) {
      await container.remove();
      return;
    }
    const vars = { authDir: authDir(manifest.id), home: HOME };
    const commandLine = [
      substitute(spec.command.command, vars),
      ...spec.command.args.map((a) => substitute(a, vars)),
    ];
    const env = Object.fromEntries(
      Object.entries(spec.command.env).map(([k, v]) => [k, substitute(v, vars)]),
    );
    const terminal = await openTtyTerminal(container.target, live.size, HOME, commandLine, {
      NO_BROWSER: 'true',
      ...env,
    });
    live.terminal = terminal;
    this.#apply(live, live.flow.started());
    // A printed token never reaches the interface: it is hidden before output is shown.
    const prefix = spec.tokenPattern
      ? (/^[A-Za-z0-9-]+/.exec(spec.tokenPattern)?.[0] ?? null)
      : null;
    const redactor = prefix ? new TokenRedactor(prefix) : null;
    let flushTimer: NodeJS.Timeout | null = null;
    terminal.onData((data) => {
      this.#apply(live, live.flow.output(data));
      this.#answer(live, data);
      if (!redactor) {
        this.#output(live, data);
        return;
      }
      const visible = redactor.push(data);
      if (visible) this.#output(live, visible);
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = redactor.holding
        ? setTimeout(() => {
            const rest = redactor.flush();
            if (rest) this.#output(live, rest);
          }, 300)
        : null;
    });
    terminal.onExit((code) => {
      this.#apply(live, live.flow.exited(code));
    });
    live.timers.push(
      setTimeout(
        () => this.#apply(live, live.flow.fail('The sign-in took too long. Start it again.')),
        SIGN_IN_TIMEOUT_MS,
      ),
    );
    if (spec.completion === 'file-appears' && spec.delivery.kind === 'copied-file') {
      const file = `${HOME}/${spec.delivery.file}`;
      const poll = (): void => {
        if (live.flow.finished) return;
        void this.#readCredentialFile(container, file).then(
          (content) => {
            if (content !== null) void this.#keepCopiedCredential(live, content);
            else live.timers.push(setTimeout(poll, FILE_POLL_MS));
          },
          (error: unknown) => this.#apply(live, live.flow.fail(toKozmoError(error).message)),
        );
      };
      live.timers.push(setTimeout(poll, FILE_POLL_MS));
    }
  }

  /** Types the answer to a question that has only one right answer here, once. */
  #answer(live: LiveSignIn, data: string): void {
    if (live.answers.length === 0) return;
    live.seen = (live.seen + stripAnsi(data)).slice(-16 * 1024);
    for (const answer of [...live.answers]) {
      if (!answer.pattern.test(live.seen)) continue;
      live.answers = live.answers.filter((a) => a !== answer);
      // A moment for the program to finish drawing its question.
      live.timers.push(
        setTimeout(() => {
          if (!live.flow.finished) live.terminal?.write(answer.input);
        }, 400),
      );
    }
  }

  async #readCredentialFile(container: TransientContainer, file: string): Promise<string | null> {
    const result = await execToCompletion(
      container.target,
      {
        command: '/bin/sh',
        args: ['-c', '[ -s "$1" ] && cat "$1"', 'kozmo-read', file],
        env: {},
        cwd: '/',
      },
      { maxOutputBytes: MAX_CREDENTIAL_FILE_BYTES },
    );
    if (result.exitCode !== 0 || result.truncated) return null;
    try {
      JSON.parse(result.stdout);
    } catch {
      return null; // Still being written.
    }
    return result.stdout;
  }

  async #keepCopiedCredential(live: LiveSignIn, content: string): Promise<void> {
    if (live.flow.finished && live.flow.state !== 'verifying') return;
    const encrypted = await this.#encrypt(content);
    this.#apply(live, live.flow.fileChecked(true));
    await this.#deps.closeProviderAgents(live.manifest.id);
    this.#store(live.manifest.id, 'subscription', encrypted);
  }

  #apply(live: LiveSignIn, events: FlowEvent[]): void {
    let changed = false;
    for (const event of events) {
      if (event.kind === 'link') {
        live.session = { ...live.session, link: event.url };
        changed = true;
      } else if (event.kind === 'code') {
        live.session = { ...live.session, userCode: event.code };
        changed = true;
      } else if (event.kind === 'token') {
        const token = event.token;
        void this.#encrypt(token)
          .then(async (encrypted) => {
            await this.#deps.closeProviderAgents(live.manifest.id);
            this.#store(live.manifest.id, 'subscription', encrypted);
          })
          .catch((error: unknown) => this.#failAfterSuccess(live, error));
      } else if (event.kind === 'verify-file') {
        void this.#verifySharedFile(live);
      } else {
        // state
        if (
          event.state === 'succeeded' ||
          event.state === 'failed' ||
          event.state === 'cancelled'
        ) {
          live.session = {
            ...live.session,
            state: event.state,
            error:
              event.state === 'failed'
                ? new KozmoError(
                    'NOT_SIGNED_IN',
                    event.reason ?? 'The sign-in did not finish.',
                  ).toUserError()
                : null,
          };
          changed = true;
          void this.#finishSignIn(live);
        }
      }
    }
    if (changed) this.#emitSession(live);
  }

  #failAfterSuccess(live: LiveSignIn, error: unknown): void {
    this.#deps.log(`Could not keep the ${live.manifest.name} credential: ${describeError(error)}`);
    live.session = { ...live.session, state: 'failed', error: toUserError(error) };
    this.#emitSession(live);
  }

  async #verifySharedFile(live: LiveSignIn): Promise<void> {
    const spec = signInSpec(live.manifest, 'subscription');
    const container = live.container;
    if (!spec || !container) {
      this.#apply(live, live.flow.fileChecked(false));
      return;
    }
    try {
      if (spec.delivery.kind === 'shared-file') {
        const file = `${authDir(live.manifest.id)}/${path.posix.basename(spec.delivery.file)}`;
        // The program may have written a file of its own over the link to the shared one.
        await execToCompletion(container.target, {
          command: '/bin/sh',
          args: ['-c', KEEP_SHARED_CREDENTIAL, 'kozmo-keep', `${HOME}/${spec.delivery.file}`, file],
          env: {},
          cwd: '/',
        });
        const result = await execToCompletion(container.target, {
          command: 'test',
          args: ['-s', file],
          env: {},
          cwd: '/',
        });
        this.#apply(live, live.flow.fileChecked(result.exitCode === 0));
        if (result.exitCode === 0) {
          await this.#deps.closeProviderAgents(live.manifest.id);
          this.#store(live.manifest.id, 'subscription', null);
        }
      } else if (spec.delivery.kind === 'copied-file') {
        const content = await this.#readCredentialFile(container, `${HOME}/${spec.delivery.file}`);
        if (content !== null) await this.#keepCopiedCredential(live, content);
        else this.#apply(live, live.flow.fileChecked(false));
      } else this.#apply(live, live.flow.fileChecked(false));
    } catch (error) {
      this.#apply(live, live.flow.fail(toKozmoError(error).message));
    }
  }

  async #finishSignIn(live: LiveSignIn): Promise<void> {
    for (const timer of live.timers) clearTimeout(timer);
    live.timers = [];
    live.terminal?.close();
    await live.container?.remove();
    // Keep the record a little while so late input calls get a clear answer.
    setTimeout(() => this.#signIns.delete(live.session.id), 60_000).unref();
  }

  #live(signInId: string): LiveSignIn {
    const live = this.#signIns.get(signInId);
    if (!live || live.flow.finished) throw new KozmoError('NOT_FOUND', 'This sign-in has ended.');
    return live;
  }

  signInInput(signInId: string, data: string): void {
    const live = this.#live(signInId);
    live.terminal?.write(data);
  }

  /** Types the code the sign-in page gave the person, then presses Enter. */
  signInSubmitCode(signInId: string, code: string): void {
    const live = this.#live(signInId);
    // One line of printable text: nothing else is ever typed for the person.
    // eslint-disable-next-line no-control-regex -- control characters are what is removed
    const text = code.replace(/[\x00-\x1f\x7f]/g, '').trim();
    if (!text) return;
    live.terminal?.write(text);
    live.timers.push(
      setTimeout(() => {
        if (!live.flow.finished) live.terminal?.write('\r');
      }, SUBMIT_ENTER_DELAY_MS),
    );
  }

  signInResize(signInId: string, size: { cols: number; rows: number }): void {
    const live = this.#live(signInId);
    // A guided sign-in keeps its wide terminal: its output is read, not shown.
    if (live.session.guide !== 'terminal') return;
    live.size = size;
    live.terminal?.resize(size.cols, size.rows);
  }

  /** Cancels a sign-in. Its container is removed in the background as soon as it exists. */
  cancelSignIn(signInId: string): void {
    const live = this.#live(signInId);
    this.#apply(live, live.flow.cancel());
  }

  /** Cancels every running sign-in and waits for their containers to be removed. */
  async shutdown(): Promise<void> {
    const running = [...this.#signIns.values()].filter((l) => !l.flow.finished);
    for (const live of running) this.#apply(live, live.flow.cancel());
    await Promise.allSettled(running.map((l) => l.done.then(() => l.container?.remove())));
  }

  /** For tests: the live sign-in's container name. */
  signInContainerName(signInId: string): string | null {
    return this.#signIns.get(signInId)?.container?.name ?? null;
  }
}

/** Read through a call so the compiler does not assume it is unchanged across awaits. */
function isOver(flow: SignInFlow): boolean {
  return flow.finished;
}

function deepMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const existing = result[key];
    if (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      typeof existing === 'object' &&
      existing !== null &&
      !Array.isArray(existing)
    ) {
      result[key] = deepMerge(
        existing as Record<string, unknown>,
        value as Record<string, unknown>,
      );
    } else result[key] = value;
  }
  return result;
}
