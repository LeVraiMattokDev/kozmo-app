import { KozmoError } from '../../shared/errors';
import type { ComputerPath, ComputerState, ComputerStats, EngineStatus } from '../../shared/model';
import type {
  Computer,
  ComputerFiles,
  ComputerProcess,
  ComputerTerminal,
  ExecResult,
  ReadResult,
} from './computer';

/**
 * NOT IMPLEMENTED YET. A container computer: one long-lived container per bot with a named home
 * volume, driven through a Docker-compatible engine API (see docs/ARCHITECTURE.md, Computers).
 *
 * Every operation rejects with `NOT_AVAILABLE_YET` so that the rest of the core and the
 * interface can already handle container bots honestly. The shape is final: replace the bodies.
 */
export class ContainerComputer implements Computer {
  readonly kind = 'container' as const;
  readonly homePath: ComputerPath = '/root';
  readonly files: ComputerFiles = {
    list: () => notYet(),
    stat: () => notYet(),
    read: (): Promise<ReadResult> => notYet(),
    write: () => notYet(),
    mkdir: () => notYet(),
    rename: () => notYet(),
    remove: () => notYet(),
    upload: () => notYet(),
    download: () => notYet(),
  };

  constructor(
    readonly id: string,
    readonly image: string,
  ) {}

  state(): ComputerState {
    return 'missing';
  }
  ensure(): Promise<void> {
    return notYet();
  }
  start(): Promise<void> {
    return notYet();
  }
  stop(): Promise<void> {
    // Nothing can be running, so stopping succeeds.
    return Promise.resolve();
  }
  exec(): Promise<ExecResult> {
    return notYet();
  }
  spawn(): Promise<ComputerProcess> {
    return notYet();
  }
  openTerminal(): Promise<ComputerTerminal> {
    return notYet();
  }
  stats(): Promise<ComputerStats> {
    return notYet();
  }
  destroy(): Promise<void> {
    return Promise.resolve();
  }
  toAgentPath(path: ComputerPath): string {
    return path;
  }
  fromAgentPath(): ComputerPath {
    throw containerError();
  }
}

/** The default base image of container computers. */
export const defaultContainerImage = 'docker.io/library/debian:13-slim';

/** NOT IMPLEMENTED YET: engine discovery. Reports that no engine support exists in this build. */
export function detectEngine(): Promise<EngineStatus> {
  return Promise.resolve({
    state: 'missing',
    name: null,
    version: null,
    endpoint: null,
    installHint: null,
    error: containerError().toUserError(),
  });
}

function containerError(): KozmoError {
  return new KozmoError(
    'NOT_AVAILABLE_YET',
    'Container computers are not available in this version of Kozmo yet. Use a local computer.',
  );
}

function notYet(): Promise<never> {
  return Promise.reject(containerError());
}
