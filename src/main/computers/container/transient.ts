import { randomUUID } from 'node:crypto';
import { describeError } from '../../../shared/errors';
import type { EngineConnection } from '../engine/service';
import type { ExecTarget } from './exec';
import {
  LABEL,
  PATH_ENV,
  containerSpec,
  hostPathForEngine,
  type EngineNames,
  type ResourceLimits,
} from './spec';

export interface TransientOptions {
  names: EngineNames;
  role: 'signin' | 'installer' | 'helper';
  image: string;
  instanceId: string;
  toolsReadOnly: boolean;
  /** False for the installer, which runs before the tools volume has `tini`. */
  useTini: boolean;
  /** Extra volumes: `{ volume, target }`, mounted read-write. */
  volumes?: readonly { volume: string; target: string }[];
  limits: ResourceLimits;
  log: (message: string) => void;
}

/**
 * A short-lived container (tools installer, sign-in, small jobs on volumes): created hardened
 * like a bot computer, started, used, and always removed afterwards.
 */
export class TransientContainer {
  readonly name: string;
  readonly target: ExecTarget;
  readonly #connection: EngineConnection;
  readonly #log: (message: string) => void;
  #removed = false;

  private constructor(
    connection: EngineConnection,
    name: string,
    target: ExecTarget,
    log: (message: string) => void,
  ) {
    this.#connection = connection;
    this.name = name;
    this.target = target;
    this.#log = log;
  }

  static async start(
    connection: EngineConnection,
    options: TransientOptions,
  ): Promise<TransientContainer> {
    const { names } = options;
    const name = names.transient(options.role, randomUUID().slice(0, 12));
    const spec = containerSpec({
      image: options.image,
      hostname: options.role,
      homeVolume: null,
      toolsVolume: names.tools,
      toolsReadOnly: options.toolsReadOnly,
      authVolumes: options.volumes ?? [],
      sharedFolders: [],
      limits: options.limits,
      labels: names.labels(options.role, { [LABEL.instance]: options.instanceId }),
      engine: connection.engine,
      hostPathForEngine: (p) => hostPathForEngine(p, process.platform, connection.engine),
      useTini: options.useTini,
    });
    const id = await connection.client.createContainer(name, spec);
    const container = new TransientContainer(
      connection,
      name,
      {
        client: connection.client,
        containerId: id,
        instanceId: options.instanceId,
        baseEnv: [PATH_ENV],
        onActivity: () => undefined,
      },
      options.log,
    );
    try {
      await connection.client.startContainer(id);
    } catch (error) {
      await container.remove();
      throw error;
    }
    return container;
  }

  /** Removes the container. Safe to call more than once; never throws. */
  async remove(): Promise<void> {
    if (this.#removed) return;
    this.#removed = true;
    try {
      await this.#connection.client.removeContainer(this.target.containerId);
    } catch (error) {
      this.#log(`Could not remove ${this.name}: ${describeError(error)}`);
    }
  }
}

/** Runs `fn` in a transient container and removes it afterwards, whatever happens. */
export async function withTransientContainer<T>(
  connection: EngineConnection,
  options: TransientOptions,
  fn: (container: TransientContainer) => Promise<T>,
): Promise<T> {
  const container = await TransientContainer.start(connection, options);
  try {
    return await fn(container);
  } finally {
    await container.remove();
  }
}
