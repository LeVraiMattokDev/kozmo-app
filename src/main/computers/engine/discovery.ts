import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { EngineClient, type EngineInfo, type EngineVersion } from './client';
import { describeEndpoint, parseEndpoint, type Endpoint } from './endpoint';
import { isEngineError } from './errors';

/** Highest Engine API version Kozmo speaks; it only uses calls that exist since 1.41. */
export const MAX_API_VERSION = '1.47';
/** Lowest version Kozmo accepts. */
export const MIN_API_VERSION = '1.41';

export type Platform = 'linux' | 'darwin' | 'win32';

/** A place where an engine may listen, and what it is called there. */
export interface Candidate {
  /** For example "Docker Desktop", "Podman (rootless)", "DOCKER_HOST". */
  label: string;
  endpoint: Endpoint;
  /** The engine a person would recognise at this place, when the place says it. */
  product: string | null;
}

export type ProbeOutcome = 'found' | 'absent' | 'refused' | 'denied' | 'failed' | 'unsupported';

export interface ProbeResult {
  candidate: Candidate;
  outcome: ProbeOutcome;
  /** Diagnostic text for logs. */
  detail: string;
  engine: FoundEngine | null;
}

/** An engine that answered, identified. */
export interface FoundEngine {
  endpoint: Endpoint;
  /** Shown to people: "Docker Engine", "Docker Desktop", "Podman", "OrbStack", … */
  name: string;
  kind: 'docker' | 'podman';
  version: string;
  apiVersion: string;
  /** True when containers run without root on the host (rootless Podman or Docker). */
  rootless: boolean;
  /** True when Docker or Podman runs inside a virtual machine (Docker Desktop, Podman machine…). */
  virtualized: boolean;
  os: string;
  arch: string;
}

export interface DiscoveryEnvironment {
  platform: Platform;
  env: Readonly<Record<string, string | undefined>>;
  homedir: string;
  readFile(file: string): string | null;
  exists(file: string): boolean;
}

/** Reads the endpoint of the Docker CLI's current context, if one is set. */
export function dockerContextEndpoint(
  environment: DiscoveryEnvironment,
): { name: string; host: string } | null {
  const configDir = environment.env['DOCKER_CONFIG'] ?? path.join(environment.homedir, '.docker');
  const config = environment.readFile(path.join(configDir, 'config.json'));
  const name =
    environment.env['DOCKER_CONTEXT'] ??
    (config === null
      ? null
      : (z.looseObject({ currentContext: z.string().optional() }).safeParse(safeJson(config)).data
          ?.currentContext ?? null));
  if (!name || name === 'default') return null;
  const digest = createHash('sha256').update(name).digest('hex');
  const meta = environment.readFile(path.join(configDir, 'contexts', 'meta', digest, 'meta.json'));
  if (meta === null) return null;
  const parsed = z
    .looseObject({
      Endpoints: z
        .looseObject({ docker: z.looseObject({ Host: z.string() }).optional() })
        .optional(),
    })
    .safeParse(safeJson(meta));
  const host = parsed.data?.Endpoints?.docker?.Host;
  return host ? { name, host } : null;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function unix(label: string, file: string, product: string | null): Candidate {
  return { label, endpoint: { kind: 'unix', path: file }, product };
}

/**
 * Every place to look, in order (docs/ARCHITECTURE.md, Computers): the person's setting,
 * `DOCKER_HOST`, the Docker CLI's current context, then the platform's usual sockets and pipes.
 * Places that cannot be parsed are returned as `unsupported` results by `discoverEngine`.
 */
export function engineCandidates(
  environment: DiscoveryEnvironment,
  explicit: string | null,
): { candidates: Candidate[]; invalid: { label: string; value: string; reason: string }[] } {
  const candidates: Candidate[] = [];
  const invalid: { label: string; value: string; reason: string }[] = [];
  const add = (label: string, value: string, product: string | null): void => {
    const parsed = parseEndpoint(value);
    if (parsed.ok) candidates.push({ label, endpoint: parsed.endpoint, product });
    else invalid.push({ label, value, reason: parsed.reason });
  };
  if (explicit) add('Your setting', explicit, null);
  const dockerHost = environment.env['DOCKER_HOST'];
  if (dockerHost) add('DOCKER_HOST', dockerHost, null);
  const context = dockerContextEndpoint(environment);
  if (context)
    add(`Docker context "${context.name}"`, context.host, productForContext(context.name));

  const home = environment.homedir;
  const runtimeDir = environment.env['XDG_RUNTIME_DIR'];
  switch (environment.platform) {
    case 'linux':
      candidates.push(unix('Docker Engine', '/var/run/docker.sock', null));
      if (runtimeDir) {
        candidates.push(
          unix(
            'Docker Engine (rootless)',
            path.posix.join(runtimeDir, 'docker.sock'),
            'Docker Engine',
          ),
        );
        candidates.push(
          unix('Podman', path.posix.join(runtimeDir, 'podman', 'podman.sock'), 'Podman'),
        );
      }
      candidates.push(unix('Podman (system)', '/run/podman/podman.sock', 'Podman'));
      candidates.push(
        unix(
          'Docker Desktop',
          path.posix.join(home, '.docker', 'desktop', 'docker.sock'),
          'Docker Desktop',
        ),
      );
      candidates.push(
        unix('Rancher Desktop', path.posix.join(home, '.rd', 'docker.sock'), 'Rancher Desktop'),
      );
      candidates.push(
        unix('Colima', path.posix.join(home, '.colima', 'default', 'docker.sock'), 'Colima'),
      );
      candidates.push(unix('Colima', path.posix.join(home, '.colima', 'docker.sock'), 'Colima'));
      break;
    case 'darwin': {
      candidates.push(
        unix(
          'Docker Desktop',
          path.posix.join(home, '.docker', 'run', 'docker.sock'),
          'Docker Desktop',
        ),
      );
      candidates.push(
        unix('OrbStack', path.posix.join(home, '.orbstack', 'run', 'docker.sock'), 'OrbStack'),
      );
      candidates.push(
        unix('Colima', path.posix.join(home, '.colima', 'default', 'docker.sock'), 'Colima'),
      );
      candidates.push(unix('Colima', path.posix.join(home, '.colima', 'docker.sock'), 'Colima'));
      candidates.push(
        unix('Rancher Desktop', path.posix.join(home, '.rd', 'docker.sock'), 'Rancher Desktop'),
      );
      const tmp = environment.env['TMPDIR'];
      if (tmp) {
        candidates.push(
          unix(
            'Podman machine',
            path.posix.join(tmp, 'podman', 'podman-machine-default-api.sock'),
            'Podman',
          ),
        );
      }
      candidates.push(
        unix(
          'Podman machine',
          path.posix.join(
            home,
            '.local',
            'share',
            'containers',
            'podman',
            'machine',
            'podman.sock',
          ),
          'Podman',
        ),
      );
      candidates.push(unix('Docker', '/var/run/docker.sock', null));
      break;
    }
    case 'win32':
      candidates.push({
        label: 'Docker Desktop',
        endpoint: { kind: 'npipe', path: '\\\\.\\pipe\\docker_engine' },
        product: null,
      });
      candidates.push({
        label: 'Podman machine',
        endpoint: { kind: 'npipe', path: '\\\\.\\pipe\\podman-machine-default' },
        product: 'Podman',
      });
      break;
  }
  // The same place may come from several sources; keep the first.
  const seen = new Set<string>();
  return {
    candidates: candidates.filter((c) => {
      const key = describeEndpoint(c.endpoint);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
    invalid,
  };
}

function productForContext(name: string): string | null {
  if (name === 'desktop-linux') return 'Docker Desktop';
  if (name === 'rancher-desktop') return 'Rancher Desktop';
  if (name === 'orbstack') return 'OrbStack';
  if (name.startsWith('colima')) return 'Colima';
  return null;
}

/** Compares "1.45" style versions. */
export function compareApiVersions(a: string, b: string): number {
  const [aMajor = 0, aMinor = 0] = a.split('.').map(Number);
  const [bMajor = 0, bMinor = 0] = b.split('.').map(Number);
  return aMajor - bMajor || aMinor - bMinor;
}

/** The API version to use with an engine, or `null` when there is no version both speak. */
export function negotiateApiVersion(
  version: Pick<EngineVersion, 'ApiVersion' | 'MinAPIVersion'>,
): string | null {
  const chosen =
    compareApiVersions(version.ApiVersion, MAX_API_VERSION) < 0
      ? version.ApiVersion
      : MAX_API_VERSION;
  if (compareApiVersions(chosen, MIN_API_VERSION) < 0) return null;
  if (version.MinAPIVersion && compareApiVersions(chosen, version.MinAPIVersion) < 0) return null;
  return chosen;
}

/** Names the engine from what it reports about itself and where it was found. */
export function identifyEngine(
  candidate: Candidate,
  version: EngineVersion,
  info: EngineInfo | null,
  apiVersion: string,
): FoundEngine {
  const components = version.Components ?? [];
  const isPodman =
    components.some((c) => /podman/i.test(c.Name)) || /podman/i.test(version.Platform?.Name ?? '');
  const platformName = version.Platform?.Name ?? '';
  const operatingSystem = info?.OperatingSystem ?? '';
  let name: string;
  if (isPodman) name = 'Podman';
  else if (/docker desktop/i.test(platformName) || /docker desktop/i.test(operatingSystem))
    name = 'Docker Desktop';
  else if (/orbstack/i.test(platformName) || /orbstack/i.test(operatingSystem)) name = 'OrbStack';
  else name = candidate.product ?? 'Docker Engine';
  const securityOptions = info?.SecurityOptions ?? [];
  const rootless = securityOptions.some((o) => /rootless/.test(o));
  const virtualized =
    name === 'Docker Desktop' ||
    name === 'OrbStack' ||
    name === 'Colima' ||
    name === 'Rancher Desktop' ||
    (isPodman && candidate.label.includes('machine')) ||
    /desktop|boot2docker|lima|orbstack/i.test(operatingSystem);
  return {
    endpoint: candidate.endpoint,
    name,
    kind: isPodman ? 'podman' : 'docker',
    version: version.Version,
    apiVersion,
    rootless,
    virtualized,
    os: version.Os ?? 'linux',
    arch: version.Arch ?? '',
  };
}

function outcomeOf(error: unknown): ProbeOutcome {
  if (isEngineError(error, 'permission-denied')) return 'denied';
  if (isEngineError(error, 'unreachable')) {
    const cause = error.cause;
    const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : null;
    return code === 'ENOENT' ? 'absent' : 'refused';
  }
  return 'failed';
}

/** Asks one candidate who it is. Never throws. */
export async function probeCandidate(candidate: Candidate, timeoutMs = 3000): Promise<ProbeResult> {
  const client = new EngineClient(candidate.endpoint);
  try {
    await client.ping(timeoutMs);
    const version = await client.version(timeoutMs);
    const apiVersion = negotiateApiVersion(version);
    if (apiVersion === null) {
      return {
        candidate,
        outcome: 'unsupported',
        detail: `API ${version.ApiVersion} (minimum ${version.MinAPIVersion ?? '?'}) is outside ${MIN_API_VERSION}..${MAX_API_VERSION}`,
        engine: null,
      };
    }
    if (version.Os && version.Os !== 'linux') {
      return {
        candidate,
        outcome: 'unsupported',
        detail: `Engine runs ${version.Os} containers`,
        engine: null,
      };
    }
    const info = await client
      .withVersion(apiVersion)
      .info(timeoutMs)
      .catch(() => null);
    return {
      candidate,
      outcome: 'found',
      detail: '',
      engine: identifyEngine(candidate, version, info, apiVersion),
    };
  } catch (error) {
    return {
      candidate,
      outcome: outcomeOf(error),
      detail: error instanceof Error ? error.message : String(error),
      engine: null,
    };
  } finally {
    client.close();
  }
}

export interface DiscoveryResult {
  engine: FoundEngine | null;
  results: ProbeResult[];
  invalid: { label: string; value: string; reason: string }[];
}

/**
 * Tries every candidate in order and returns the first engine that answers, with what was found
 * at the other places (for the explanation shown when none works).
 */
export async function discoverEngine(
  environment: DiscoveryEnvironment,
  explicit: string | null,
  probe: (candidate: Candidate) => Promise<ProbeResult> = probeCandidate,
): Promise<DiscoveryResult> {
  const { candidates, invalid } = engineCandidates(environment, explicit);
  const results: ProbeResult[] = [];
  if (invalid.some((i) => i.label === 'Your setting')) return { engine: null, results, invalid };
  for (const candidate of candidates) {
    // Skip sockets that do not exist without connecting (named pipes cannot be checked this way).
    // The person's own setting is authoritative: never silently use something else.
    const authoritative = candidate.label === 'Your setting';
    if (candidate.endpoint.kind === 'unix' && !environment.exists(candidate.endpoint.path)) {
      results.push({ candidate, outcome: 'absent', detail: 'no socket', engine: null });
      if (authoritative) return { engine: null, results, invalid };
      continue;
    }
    const result = await probe(candidate);
    results.push(result);
    if (result.engine) return { engine: result.engine, results, invalid };
    if (authoritative) return { engine: null, results, invalid };
  }
  return { engine: null, results, invalid };
}

/** Plain-words instructions to get a container engine on this platform. */
export function installHint(platform: Platform): string {
  switch (platform) {
    case 'linux':
      return 'Install Docker Engine (docs.docker.com/engine/install) or Podman (podman.io), then start it. For Podman, also run: systemctl --user enable --now podman.socket';
    case 'darwin':
      return 'Install Docker Desktop (docker.com/products/docker-desktop), OrbStack (orbstack.dev) or Podman Desktop (podman-desktop.io), then start it.';
    case 'win32':
      return 'Install Docker Desktop (docker.com/products/docker-desktop) or Podman Desktop (podman-desktop.io), then start it.';
  }
}
