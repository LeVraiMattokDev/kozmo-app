import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { KozmoError, describeError } from '../../../shared/errors';
import type { EngineStatus } from '../../../shared/model';
import { EngineClient } from './client';
import {
  discoverEngine,
  installHint,
  type DiscoveryEnvironment,
  type DiscoveryResult,
  type FoundEngine,
  type Platform,
} from './discovery';
import { describeEndpoint } from './endpoint';
import { isEngineGone } from './errors';

export function hostPlatform(): Platform {
  return process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux';
}

/** The real machine, for discovery. */
export function hostEnvironment(): DiscoveryEnvironment {
  return {
    platform: hostPlatform(),
    env: process.env,
    homedir: homedir(),
    readFile: (file) => {
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
    exists: (file) => existsSync(file),
  };
}

export interface EngineServiceOptions {
  environment: () => DiscoveryEnvironment;
  /** The person's explicit endpoint setting, or `null`. */
  explicitEndpoint: () => string | null;
  /** Called whenever the status changes (found, lost, back). */
  onChange: (status: EngineStatus) => void;
  discover?: (
    environment: DiscoveryEnvironment,
    explicit: string | null,
  ) => Promise<DiscoveryResult>;
  now?: () => number;
  log: (message: string) => void;
}

export interface EngineConnection {
  client: EngineClient;
  engine: FoundEngine;
}

const initialStatus: EngineStatus = {
  state: 'checking',
  name: null,
  version: null,
  endpoint: null,
  installHint: null,
  error: null,
  kind: null,
  rootless: null,
  attempts: [],
  checkedAt: null,
};

/**
 * Finds the container engine, keeps one client for it, and notices when it goes away or comes
 * back: on demand, after a request fails because the engine is gone, and on a timer while
 * `watch(true)` (Kozmo watches while container computers exist).
 */
export class EngineService {
  readonly #options: EngineServiceOptions;
  #connection: EngineConnection | null = null;
  #status: EngineStatus = initialStatus;
  #inflight: Promise<EngineStatus> | null = null;
  #timer: NodeJS.Timeout | null = null;
  #watching = false;

  constructor(options: EngineServiceOptions) {
    this.#options = options;
  }

  status(): EngineStatus {
    return this.#status;
  }

  /** Looks again, now. Concurrent calls share one check. */
  check(): Promise<EngineStatus> {
    this.#inflight ??= this.#check().finally(() => {
      this.#inflight = null;
    });
    return this.#inflight;
  }

  async #check(): Promise<EngineStatus> {
    const environment = this.#options.environment();
    const discover = this.#options.discover ?? discoverEngine;
    let result: DiscoveryResult;
    try {
      result = await discover(environment, this.#options.explicitEndpoint());
    } catch (error) {
      this.#options.log(`Engine discovery failed: ${describeError(error)}`);
      result = { engine: null, results: [], invalid: [] };
    }
    const now = (this.#options.now ?? Date.now)();
    const attempts: EngineStatus['attempts'] = [
      ...result.invalid.map((i) => ({
        label: i.label,
        endpoint: i.value,
        outcome: 'unsupported' as const,
      })),
      ...result.results.map((r) => ({
        label: r.candidate.label,
        endpoint: describeEndpoint(r.candidate.endpoint),
        outcome: r.outcome,
      })),
    ];
    for (const r of result.results) {
      if (r.outcome !== 'absent' && r.outcome !== 'found') {
        this.#options.log(
          `Engine at ${describeEndpoint(r.candidate.endpoint)}: ${r.outcome} (${r.detail})`,
        );
      }
    }
    let status: EngineStatus;
    const engine = result.engine;
    if (engine) {
      if (
        !this.#connection ||
        describeEndpoint(this.#connection.engine.endpoint) !== describeEndpoint(engine.endpoint) ||
        this.#connection.engine.apiVersion !== engine.apiVersion
      ) {
        this.#connection?.client.close();
        this.#connection = { client: new EngineClient(engine.endpoint, engine.apiVersion), engine };
      } else {
        this.#connection = { client: this.#connection.client, engine };
      }
      status = {
        state: 'found',
        name: engine.name,
        version: engine.version,
        endpoint: describeEndpoint(engine.endpoint),
        installHint: null,
        error: null,
        kind: engine.kind,
        rootless: engine.rootless,
        attempts,
        checkedAt: now,
      };
    } else {
      this.#connection?.client.close();
      this.#connection = null;
      const denied = result.results.find((r) => r.outcome === 'denied');
      const unsupported = result.results.find((r) => r.outcome === 'unsupported');
      const explicitInvalid = result.invalid.find((i) => i.label === 'Your setting');
      let error: KozmoError;
      if (explicitInvalid) {
        error = new KozmoError(
          'ENGINE_MISSING',
          `The container engine address in Settings cannot be used: ${explicitInvalid.reason}.`,
        );
      } else if (denied) {
        error = new KozmoError(
          'ENGINE_MISSING',
          hostPlatform() === 'linux'
            ? `A container engine was found at ${describeEndpoint(denied.candidate.endpoint)}, but this user may not use it. Add yourself to the "docker" group (sudo usermod -aG docker $USER, then sign out and in again), or use rootless Podman.`
            : `A container engine was found at ${describeEndpoint(denied.candidate.endpoint)}, but Kozmo is not allowed to use it.`,
        );
      } else if (unsupported) {
        error = new KozmoError(
          'ENGINE_MISSING',
          `The container engine at ${describeEndpoint(unsupported.candidate.endpoint)} cannot run Kozmo's computers (it may be too old, or set to Windows containers).`,
        );
      } else {
        error = new KozmoError('ENGINE_MISSING');
      }
      status = {
        state: denied || unsupported || explicitInvalid ? 'error' : 'missing',
        name: null,
        version: null,
        endpoint: null,
        installHint: installHint(environment.platform),
        error: error.toUserError(),
        kind: null,
        rootless: null,
        attempts,
        checkedAt: now,
      };
    }
    this.#setStatus(status);
    return status;
  }

  #setStatus(status: EngineStatus): void {
    const previous = this.#status;
    this.#status = status;
    if (
      previous.state !== status.state ||
      previous.endpoint !== status.endpoint ||
      previous.version !== status.version
    ) {
      this.#options.onChange(status);
    }
  }

  /** The engine to use, finding it first when needed. Rejects with `ENGINE_MISSING`. */
  async connect(): Promise<EngineConnection> {
    if (this.#connection) return this.#connection;
    const status = await this.check();
    const found = this.current();
    if (found) return found;
    throw new KozmoError('ENGINE_MISSING', status.error?.message ?? undefined, {
      detail: status.attempts.map((a) => `${a.label} ${a.endpoint}: ${a.outcome}`).join('; '),
    });
  }

  /** The engine as last found, without checking. */
  current(): EngineConnection | null {
    return this.#connection;
  }

  /** Tells the service a request failed; when the engine is gone, it re-checks. */
  noteFailure(error: unknown): void {
    if (!isEngineGone(error)) return;
    void this.check();
  }

  /** Watches the engine on a timer (every 10 s while found, 5 s while missing). */
  watch(enabled: boolean): void {
    this.#watching = enabled;
    if (!enabled) {
      if (this.#timer) clearTimeout(this.#timer);
      this.#timer = null;
      return;
    }
    if (this.#timer) return;
    this.#schedule();
  }

  #schedule(): void {
    if (!this.#watching) return;
    const delay = this.#connection ? 10_000 : 5_000;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#tick().finally(() => this.#schedule());
    }, delay);
    this.#timer.unref();
  }

  async #tick(): Promise<void> {
    const connection = this.#connection;
    if (connection) {
      try {
        await connection.client.ping(3000);
        return;
      } catch (error) {
        this.#options.log(`Engine stopped answering: ${describeError(error)}`);
      }
    }
    await this.check();
  }

  close(): void {
    this.watch(false);
    this.#connection?.client.close();
    this.#connection = null;
  }
}
