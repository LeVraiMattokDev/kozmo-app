import { createHash } from 'node:crypto';
import path from 'node:path';
import type { SharedFolder } from '../../../shared/model';
import type { FoundEngine } from '../engine/discovery';
import { PID_DIR } from './exec';

/** Where the shared tools volume is mounted, read-only, in every bot computer. */
export const TOOLS_MOUNT = '/opt/kozmo';
/** Where a provider's auth volume is mounted (`/opt/kozmo-auth/<providerId>`). */
export const AUTH_MOUNT_ROOT = '/opt/kozmo-auth';
export const HOME = '/root';
export const PATH_ENV = `PATH=${TOOLS_MOUNT}/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`;

/**
 * Capabilities a bot computer keeps; everything else is dropped. `CHOWN`, `DAC_OVERRIDE`,
 * `SETUID` and `SETGID` are what `apt-get` needs; the others are in Docker's default set and
 * common maintainer scripts and dev servers rely on them. Dropped from Docker's defaults:
 * `MKNOD`, `NET_RAW`, `SETPCAP`, `SYS_CHROOT`, `AUDIT_WRITE` (docs/providers.md).
 */
export const CAPABILITIES = [
  'CHOWN',
  'DAC_OVERRIDE',
  'FOWNER',
  'FSETID',
  'SETUID',
  'SETGID',
  'SETFCAP',
  'KILL',
  'NET_BIND_SERVICE',
] as const;

export const LABEL = {
  managed: 'app.kozmo.managed',
  owner: 'app.kozmo.owner',
  role: 'app.kozmo.role',
  computer: 'app.kozmo.computer',
  spec: 'app.kozmo.spec',
  provider: 'app.kozmo.provider',
  /** The Kozmo process a short-lived container belongs to. */
  instance: 'app.kozmo.instance',
} as const;

export type ObjectRole = 'computer' | 'home' | 'tools' | 'auth' | 'signin' | 'installer' | 'helper';

/**
 * Names and labels of everything Kozmo creates on the engine. Every object carries
 * `app.kozmo.managed`, the installation's `app.kozmo.owner` and a role, and is named with the
 * prefix; Kozmo only ever lists, changes or removes objects that carry its owner label.
 */
export class EngineNames {
  constructor(
    /** "kozmo-" for the app, "kozmo-test-" in tests. */
    readonly prefix: string,
    /** A random id of this Kozmo installation (its data directory). */
    readonly owner: string,
  ) {}

  container(computerId: string): string {
    return `${this.prefix}computer-${computerId}`;
  }
  /** The image a computer's container is saved to when it must be recreated. */
  savedImage(computerId: string): string {
    return `localhost/${this.prefix}computer-${computerId.toLowerCase()}`;
  }
  home(computerId: string): string {
    return `${this.prefix}home-${computerId}`;
  }
  get tools(): string {
    return `${this.prefix}tools`;
  }
  /**
   * A provider's shared credential volume. Named after the installation too: another Kozmo on
   * the same engine (another data directory or person) must never mount this one's sign-ins.
   */
  auth(providerId: string): string {
    return `${this.prefix}auth-${this.owner}-${providerId}`;
  }
  transient(role: 'signin' | 'installer' | 'helper', id: string): string {
    return `${this.prefix}${role}-${id}`;
  }

  labels(role: ObjectRole, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
    return { [LABEL.managed]: 'true', [LABEL.owner]: this.owner, [LABEL.role]: role, ...extra };
  }

  /** Label filters that select this installation's objects (of one role). */
  filters(role?: ObjectRole): string[] {
    return [`${LABEL.owner}=${this.owner}`, ...(role ? [`${LABEL.role}=${role}`] : [])];
  }
}

export interface ResourceLimits {
  memoryBytes: number;
  pids: number;
  /** CPUs, applied on Docker only (rootless Podman often cannot delegate the cpu controller). */
  cpus: number | null;
}

export interface ComputerSpecInput {
  image: string;
  hostname: string;
  homeVolume: string | null;
  toolsVolume: string;
  toolsReadOnly: boolean;
  /** Auth volumes of the bot's provider: mounted read-write at their target. */
  authVolumes: readonly { volume: string; target: string }[];
  sharedFolders: readonly SharedFolder[];
  /**
   * Real paths of this machine no bot may see even inside a folder shared with it (Kozmo's data,
   * the folders that hold container engine sockets): each is covered by an empty folder.
   */
  hiddenHostPaths?: readonly string[];
  limits: ResourceLimits;
  labels: Readonly<Record<string, string>>;
  engine: Pick<FoundEngine, 'kind'>;
  /** Translates a host folder to what the engine expects (Podman machine on Windows). */
  hostPathForEngine: (hostPath: string) => string;
  /** Without the tools volume (installer containers), PID 1 is a plain `sleep`. */
  useTini: boolean;
}

/** The hardened container a bot's computer (or a short-lived helper) runs in. */
export function containerSpec(input: ComputerSpecInput): Record<string, unknown> {
  const isPodman = input.engine.kind === 'podman';
  const mounts: Record<string, unknown>[] = [];
  // Empty folders laid over hidden paths. Podman fills a tmpfs with what it covers unless told
  // not to (`notmpcopyup`), which would copy the hidden folder in; Docker never does and refuses
  // the option.
  const covers: Record<string, string> = {};
  const coverOptions = `ro,size=65536,mode=0555${isPodman ? ',notmpcopyup' : ''}`;
  if (input.homeVolume) mounts.push({ Type: 'volume', Source: input.homeVolume, Target: HOME });
  mounts.push({
    Type: 'volume',
    Source: input.toolsVolume,
    Target: TOOLS_MOUNT,
    ReadOnly: input.toolsReadOnly,
  });
  for (const auth of input.authVolumes)
    mounts.push({ Type: 'volume', Source: auth.volume, Target: auth.target });
  for (const folder of input.sharedFolders) {
    mounts.push({
      Type: 'bind',
      Source: input.hostPathForEngine(folder.hostPath),
      Target: `/shared/${folder.name}`,
      ReadOnly: folder.readOnly,
    });
    for (const hidden of input.hiddenHostPaths ?? []) {
      const relative = path.relative(folder.hostPath, hidden);
      if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) continue;
      covers[`/shared/${folder.name}/${relative.split(path.sep).join('/')}`] = coverOptions;
    }
  }
  return {
    Image: input.image,
    Hostname: input.hostname,
    // PID 1 is tini from the tools volume: it reaps zombies and forwards SIGTERM. The engines'
    // own Init option is not portable (rootless Podman fails without catatonit installed).
    Entrypoint: input.useTini ? [`${TOOLS_MOUNT}/bin/tini`, '-s', '--'] : ['sleep'],
    Cmd: input.useTini ? ['sleep', 'infinity'] : ['infinity'],
    Env: [PATH_ENV, 'LANG=C.UTF-8', `HOME=${HOME}`],
    WorkingDir: HOME,
    Labels: input.labels,
    HostConfig: {
      Mounts: mounts,
      Tmpfs: { [PID_DIR]: 'rw,nosuid,nodev,noexec,mode=0700,size=1m', ...covers },
      CapDrop: ['ALL'],
      CapAdd: [...CAPABILITIES],
      SecurityOpt: ['no-new-privileges'],
      Privileged: false,
      ReadonlyRootfs: false,
      Memory: input.limits.memoryBytes,
      MemorySwap: input.limits.memoryBytes,
      PidsLimit: input.limits.pids,
      ...(isPodman || input.limits.cpus === null
        ? {}
        : { NanoCpus: Math.round(input.limits.cpus * 1e9) }),
      // Podman: leave the network out, so rootless uses its default (pasta or slirp4netns).
      ...(isPodman
        ? {}
        : {
            NetworkMode: 'bridge',
            LogConfig: { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '1' } },
          }),
      RestartPolicy: { Name: 'no' },
      Init: false,
    },
  };
}

/** A stable hash of what defines a container; a change means it must be recreated. */
export function specHash(spec: Record<string, unknown>): string {
  const { Labels: _labels, ...rest } = spec;
  return createHash('sha256').update(JSON.stringify(rest)).digest('hex').slice(0, 16);
}

/** Default limits from this machine's size. */
export function defaultLimits(totalMemoryBytes: number, cpuCount: number): ResourceLimits {
  const gib = 1024 ** 3;
  const memoryBytes = Math.max(1 * gib, Math.min(8 * gib, Math.floor(totalMemoryBytes / 2)));
  return {
    memoryBytes,
    pids: 2048,
    cpus: Math.max(1, Math.min(cpuCount, Math.ceil(cpuCount / 2))),
  };
}

/**
 * The path an engine expects for a folder of this machine. Docker Desktop takes Windows paths
 * as they are; a Podman machine on Windows sees drives under `/mnt/<letter>`.
 */
export function hostPathForEngine(
  hostPath: string,
  platform: NodeJS.Platform,
  engine: Pick<FoundEngine, 'kind'>,
): string {
  if (platform === 'win32' && engine.kind === 'podman') {
    const match = /^([A-Za-z]):[\\/](.*)$/.exec(hostPath);
    if (match?.[1] !== undefined)
      return `/mnt/${match[1].toLowerCase()}/${(match[2] ?? '').replace(/\\/g, '/')}`;
  }
  return hostPath;
}
