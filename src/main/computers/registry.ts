import path from 'node:path';
import { KozmoError, describeError, type UserError } from '../../shared/errors';
import type {
  Computer as ComputerRecord,
  ComputerProgress,
  ComputerState,
} from '../../shared/model';
import type { EventSink } from '../../shared/ipc';
import type { Store, StoredComputer } from '../storage/store';
import type { Computer } from './computer';
import {
  ContainerComputer,
  type ContainerConfig,
  type ContainerContext,
} from './container/computer';
import { LABEL } from './container/spec';
import type { EngineConnection } from './engine/service';
import { LocalComputer } from './local';

export function toPublicComputer(record: StoredComputer): ComputerRecord {
  const { localPathOwned: _owned, ...rest } = record;
  return rest;
}

export interface NewComputerSpec {
  id: string;
  botId: string;
  kind: 'local' | 'container';
  /** For local computers: the folder, or `null` to create one under `computersDir`. */
  localPath: string | null;
  image: string | null;
  now: number;
}

/** What container computers need from the rest of the core. */
export interface ContainerSupport {
  context: ContainerContext;
  /** The container's makeup for a computer record (its bot's provider decides the auth volumes). */
  config(record: StoredComputer): ContainerConfig;
}

/**
 * Owns the live `Computer` instances and keeps their records and the interface in sync.
 */
export class ComputerRegistry {
  readonly #store: Store;
  readonly #events: EventSink;
  readonly #computersDir: string;
  readonly #containers: ContainerSupport;
  readonly #instances = new Map<string, Computer>();
  #lastProgress = new Map<string, number>();

  constructor(store: Store, events: EventSink, computersDir: string, containers: ContainerSupport) {
    this.#store = store;
    this.#events = events;
    this.#computersDir = computersDir;
    this.#containers = containers;
    // Nothing of Kozmo's runs before the app starts: normalise states left by the previous run.
    // Container computers are checked against the engine by `reconcile` once it is found.
    for (const record of store.listComputers()) {
      const state: ComputerState = record.state === 'missing' ? 'missing' : 'stopped';
      if (state !== record.state || record.error) {
        store.updateComputer({ ...record, state, error: null });
      }
    }
  }

  get baseImage(): string {
    return this.#containers.context.tools.baseImage;
  }

  create(spec: NewComputerSpec): StoredComputer {
    const record: StoredComputer =
      spec.kind === 'local'
        ? {
            id: spec.id,
            botId: spec.botId,
            kind: 'local',
            state: 'missing',
            image: null,
            localPath: spec.localPath ?? path.join(this.#computersDir, spec.id),
            localPathOwned: spec.localPath === null,
            homePath: '/',
            sharedFolders: [],
            error: null,
            createdAt: spec.now,
          }
        : {
            id: spec.id,
            botId: spec.botId,
            kind: 'container',
            state: 'missing',
            image: spec.image ?? this.baseImage,
            localPath: null,
            localPathOwned: false,
            homePath: '/root',
            sharedFolders: [],
            error: null,
            createdAt: spec.now,
          };
    this.#store.insertComputer(record);
    return record;
  }

  record(id: string): StoredComputer {
    const record = this.#store.getComputer(id);
    if (!record) throw new KozmoError('NOT_FOUND');
    return record;
  }

  /** The live instance of a computer, created on first use. */
  get(id: string): Computer {
    const existing = this.#instances.get(id);
    if (existing) return existing;
    const record = this.record(id);
    let computer: Computer;
    if (record.kind === 'local') {
      if (record.localPath === null)
        throw new KozmoError('INTERNAL', undefined, { detail: 'Local computer without path' });
      computer = new LocalComputer({
        id,
        root: record.localPath,
        ownsRoot: record.localPathOwned,
        onStateChange: (state) => this.setState(id, state, null),
      });
    } else {
      computer = new ContainerComputer({
        id,
        context: this.#containers.context,
        config: () => this.#containers.config(this.record(id)),
        onStateChange: (state, error) => this.setState(id, state, error),
        onProgress: (progress) => this.#emitProgress(progress),
      });
    }
    this.#instances.set(id, computer);
    return computer;
  }

  /** At most four progress events per second per computer, but always the last one. */
  #emitProgress(progress: ComputerProgress): void {
    const now = Date.now();
    const last = this.#lastProgress.get(progress.computerId) ?? 0;
    if (!progress.done && now - last < 250) return;
    this.#lastProgress.set(progress.computerId, now);
    this.#events.emit('computer.progress', { progress });
  }

  setState(id: string, state: ComputerState, error: UserError | null): void {
    const record = this.#store.getComputer(id);
    if (!record) return;
    if (record.state === state && JSON.stringify(record.error) === JSON.stringify(error)) return;
    const next = { ...record, state, error };
    this.#store.updateComputer(next);
    this.#events.emit('computer.changed', { computer: toPublicComputer(next) });
  }

  update(record: StoredComputer): void {
    this.#store.updateComputer(record);
    this.#events.emit('computer.changed', { computer: toPublicComputer(record) });
  }

  /** Forgets the live instance (after destroy or reset). */
  forget(id: string): void {
    this.#instances.delete(id);
  }

  /** Live instances (for idle checks and shutdown). */
  live(): Computer[] {
    return [...this.#instances.values()];
  }

  hasContainerComputers(): boolean {
    return this.#store.listComputers().some((c) => c.kind === 'container');
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled([...this.#instances.values()].map((c) => c.stop()));
  }

  /**
   * Leaves container computers running but ends every process Kozmo started in them (used when
   * the app quits and the settings keep computers running).
   */
  async releaseAll(): Promise<void> {
    await Promise.allSettled(
      [...this.#instances.values()].map((c) =>
        c instanceof ContainerComputer ? c.release() : c.stop(),
      ),
    );
  }

  /**
   * Reads the real state of every container computer from the engine (at start and when the
   * engine comes back), and removes this installation's engine objects whose computer no longer
   * exists (left by a crash or by a bot deleted while the engine was away).
   */
  async reconcile(connection: EngineConnection, log: (message: string) => void): Promise<void> {
    const records = this.#store.listComputers().filter((c) => c.kind === 'container');
    for (const record of records) {
      const computer = this.get(record.id);
      if (computer instanceof ContainerComputer) {
        await computer
          .refresh()
          .catch((error: unknown) =>
            log(`Refresh of ${record.id} failed: ${describeError(error)}`),
          );
      }
    }
    const known = new Set(records.map((r) => r.id));
    const { client } = connection;
    const { names } = this.#containers.context;
    try {
      for (const container of await client.listContainers(names.filters())) {
        const role = container.Labels?.[LABEL.role];
        const computerId = container.Labels?.[LABEL.computer];
        // Short-lived containers this very process is using (a sign-in, the tools installer)
        // are not leftovers, even when the engine comes back while they run.
        const transient =
          (role === 'installer' || role === 'signin' || role === 'helper') &&
          container.Labels?.[LABEL.instance] !== this.#containers.context.instanceId;
        const orphan = role === 'computer' && computerId !== undefined && !known.has(computerId);
        if (transient || orphan) {
          log(`Removing leftover ${role} container ${container.Names?.[0] ?? container.Id}`);
          await client.removeContainer(container.Id);
        }
      }
      for (const volume of await client.listVolumes(names.filters('home'))) {
        const computerId = volume.Labels?.[LABEL.computer];
        if (computerId !== undefined && !known.has(computerId)) {
          log(`Removing the home volume of deleted computer ${computerId}`);
          await client
            .removeVolume(volume.Name)
            .catch((error: unknown) => log(describeError(error)));
        }
      }
    } catch (error) {
      log(`Clean-up of leftover engine objects failed: ${describeError(error)}`);
    }
  }
}
