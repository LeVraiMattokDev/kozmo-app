import path from 'node:path';
import { KozmoError, type UserError } from '../../shared/errors';
import type { Computer as ComputerRecord, ComputerState } from '../../shared/model';
import type { EventSink } from '../../shared/ipc';
import type { Store, StoredComputer } from '../storage/store';
import type { Computer } from './computer';
import { ContainerComputer, defaultContainerImage } from './container';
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

/**
 * Owns the live `Computer` instances and keeps their records and the interface in sync.
 */
export class ComputerRegistry {
  readonly #store: Store;
  readonly #events: EventSink;
  readonly #computersDir: string;
  readonly #instances = new Map<string, Computer>();

  constructor(store: Store, events: EventSink, computersDir: string) {
    this.#store = store;
    this.#events = events;
    this.#computersDir = computersDir;
    // Nothing runs before the app starts: normalise states left by the previous run.
    for (const record of store.listComputers()) {
      const state: ComputerState =
        record.kind === 'container'
          ? 'missing'
          : record.state === 'missing'
            ? 'missing'
            : 'stopped';
      if (state !== record.state || record.error) {
        store.updateComputer({ ...record, state, error: null });
      }
    }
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
            image: spec.image ?? defaultContainerImage,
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
      computer = new ContainerComputer(id, record.image ?? defaultContainerImage);
    }
    this.#instances.set(id, computer);
    return computer;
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

  async stopAll(): Promise<void> {
    await Promise.allSettled([...this.#instances.values()].map((c) => c.stop()));
  }
}
