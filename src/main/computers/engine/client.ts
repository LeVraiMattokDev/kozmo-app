import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { z } from 'zod';
import { connectOptions, describeEndpoint, type Endpoint } from './endpoint';
import { EngineError, type EngineErrorKind } from './errors';

/** Default time an engine call may take before it fails with `timeout`. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** Largest JSON answer Kozmo reads from the engine. */
const MAX_BODY_BYTES = 64 * 1024 * 1024;

export interface RequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD';
  path: string;
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
  /** JSON-serialised unless it is a Buffer. */
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Skip the API version prefix (`/_ping`, `/version`). */
  unversioned?: boolean;
}

export interface EngineResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function kindForStatus(status: number): EngineErrorKind {
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if (status >= 500) return 'server';
  return 'bad-request';
}

function socketErrorKind(error: unknown): EngineErrorKind {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
  if (code === 'EACCES' || code === 'EPERM') return 'permission-denied';
  return 'unreachable';
}

/** The engine's `{ "message": … }` error text, or the raw body. */
function engineMessage(body: Buffer): string {
  const text = body.toString('utf8').trim();
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && 'message' in parsed) {
      return String(parsed.message);
    }
  } catch {
    // Not JSON: use the text as it is.
  }
  return text.slice(0, 2000);
}

function buildPath(version: string | null, options: RequestOptions): string {
  const prefix = options.unversioned || version === null ? '' : `/v${version}`;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  const query = params.toString();
  return `${prefix}${options.path}${query ? `?${query}` : ''}`;
}

function encodeBody(body: unknown): { data: Buffer; type: string } | null {
  if (body === undefined) return null;
  if (Buffer.isBuffer(body)) return { data: body, type: 'application/x-tar' };
  return { data: Buffer.from(JSON.stringify(body)), type: 'application/json' };
}

const VersionSchema = z.looseObject({
  Version: z.string(),
  ApiVersion: z.string(),
  MinAPIVersion: z.string().optional(),
  Os: z.string().optional(),
  Arch: z.string().optional(),
  Platform: z.looseObject({ Name: z.string() }).optional(),
  Components: z
    .array(z.looseObject({ Name: z.string(), Version: z.string().optional() }))
    .nullish(),
});
export type EngineVersion = z.infer<typeof VersionSchema>;

const InfoSchema = z.looseObject({
  OperatingSystem: z.string().optional(),
  SecurityOptions: z.array(z.string()).nullish(),
  NCPU: z.number().optional(),
  MemTotal: z.number().optional(),
  OSType: z.string().optional(),
  Name: z.string().optional(),
});
export type EngineInfo = z.infer<typeof InfoSchema>;

const IdSchema = z.looseObject({ Id: z.string() });

export const ContainerInspectSchema = z.looseObject({
  Id: z.string(),
  Name: z.string().optional(),
  Image: z.string().optional(),
  State: z.looseObject({
    Status: z.string(),
    Running: z.boolean(),
    ExitCode: z.number().optional(),
    OOMKilled: z.boolean().optional(),
  }),
  Config: z.looseObject({ Labels: z.record(z.string(), z.string()).nullish() }).optional(),
});
export type ContainerInspect = z.infer<typeof ContainerInspectSchema>;

const ContainerSummarySchema = z.looseObject({
  Id: z.string(),
  Names: z.array(z.string()).nullish(),
  State: z.string().optional(),
  Labels: z.record(z.string(), z.string()).nullish(),
});
export type ContainerSummary = z.infer<typeof ContainerSummarySchema>;

const VolumeSchema = z.looseObject({
  Name: z.string(),
  Labels: z.record(z.string(), z.string()).nullish(),
  Mountpoint: z.string().optional(),
});
export type Volume = z.infer<typeof VolumeSchema>;

const ExecInspectSchema = z.looseObject({
  Running: z.boolean(),
  ExitCode: z.number().nullable().optional(),
  Pid: z.number().optional(),
});
export type ExecInspect = z.infer<typeof ExecInspectSchema>;

export const StatsSchema = z.looseObject({
  memory_stats: z
    .looseObject({ usage: z.number().optional(), limit: z.number().optional() })
    .optional(),
  pids_stats: z.looseObject({ current: z.number().optional() }).optional(),
  cpu_stats: z
    .looseObject({
      cpu_usage: z.looseObject({ total_usage: z.number() }).optional(),
      system_cpu_usage: z.number().optional(),
      online_cpus: z.number().optional(),
    })
    .optional(),
  precpu_stats: z
    .looseObject({
      cpu_usage: z.looseObject({ total_usage: z.number() }).optional(),
      system_cpu_usage: z.number().optional(),
    })
    .optional(),
});
export type ContainerStats = z.infer<typeof StatsSchema>;

/** One progress line of an image pull. */
export interface PullProgress {
  /** Fraction of bytes downloaded across layers whose size is known, or `null`. */
  fraction: number | null;
  status: string;
}

/**
 * A small typed client for the Docker Engine API (also served by Podman's compatibility
 * layer), over `node:http` only. Every failure is an `EngineError`.
 */
export class EngineClient {
  readonly endpoint: Endpoint;
  /** API version used as the path prefix, for example "1.45"; `null` for unversioned calls. */
  readonly apiVersion: string | null;
  readonly #agent: http.Agent;

  constructor(endpoint: Endpoint, apiVersion: string | null = null, agent?: http.Agent) {
    this.endpoint = endpoint;
    this.apiVersion = apiVersion;
    this.#agent = agent ?? new http.Agent({ keepAlive: true, maxSockets: 32 });
  }

  /** The same endpoint with another API version (shares connections). */
  withVersion(apiVersion: string): EngineClient {
    return new EngineClient(this.endpoint, apiVersion, this.#agent);
  }

  close(): void {
    this.#agent.destroy();
  }

  get description(): string {
    return describeEndpoint(this.endpoint);
  }

  // --- Transport -----------------------------------------------------------------------------

  request(options: RequestOptions): Promise<EngineResponse> {
    return new Promise<EngineResponse>((resolve, reject) => {
      const encoded = encodeBody(options.body);
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      let settled = false;
      const fail = (error: EngineError): void => {
        if (settled) return;
        settled = true;
        cleanup();
        req.destroy();
        reject(error);
      };
      const req = http.request({
        ...connectOptions(this.endpoint),
        agent: this.#agent,
        method: options.method,
        path: buildPath(this.apiVersion, options),
        headers: {
          Host: 'engine',
          ...(encoded
            ? { 'Content-Type': encoded.type, 'Content-Length': encoded.data.length }
            : {}),
        },
      });
      const timer = setTimeout(
        () =>
          fail(
            new EngineError(
              'timeout',
              `${options.method} ${options.path} took over ${timeoutMs} ms`,
            ),
          ),
        timeoutMs,
      );
      const onAbort = (): void => fail(new EngineError('cancelled', 'Request cancelled'));
      options.signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = (): void => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };
      req.on('error', (error) =>
        fail(new EngineError(socketErrorKind(error), error.message, { cause: error })),
      );
      req.on('response', (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            fail(new EngineError('protocol', 'Engine answer too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', (error) =>
          fail(new EngineError('unreachable', error.message, { cause: error })),
        );
        res.on('end', () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      });
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      req.end(encoded?.data);
    });
  }

  /** A request that must succeed (2xx or 304); fails with an `EngineError` otherwise. */
  async call(options: RequestOptions): Promise<EngineResponse> {
    const response = await this.request(options);
    if (response.status >= 400) {
      throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
        status: response.status,
      });
    }
    return response;
  }

  async json<T>(options: RequestOptions, schema: z.ZodType<T>): Promise<T> {
    const response = await this.call(options);
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body.toString('utf8'));
    } catch (error) {
      throw new EngineError('protocol', `Invalid JSON from ${options.path}`, { cause: error });
    }
    const checked = schema.safeParse(parsed);
    if (!checked.success) {
      throw new EngineError(
        'protocol',
        `Unexpected answer from ${options.path}: ${checked.error.message}`,
      );
    }
    return checked.data;
  }

  /**
   * Starts a request whose answer is a raw bidirectional stream (exec start, attach). Writes the
   * HTTP request by hand on a plain socket and returns that socket once the headers are read, so
   * engines that answer `101 Switching Protocols` (Docker, Podman) and those that answer `200`
   * with a raw stream both work, and no HTTP parser stays on the socket.
   */
  hijack(options: { path: string; body: unknown; timeoutMs?: number }): Promise<Duplex> {
    return new Promise<Duplex>((resolve, reject) => {
      const encoded = encodeBody(options.body);
      const socket =
        this.endpoint.kind === 'tcp'
          ? net.connect({ host: this.endpoint.host, port: this.endpoint.port })
          : net.connect({ path: this.endpoint.path });
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      let settled = false;
      let head = Buffer.alloc(0);
      const timer = setTimeout(
        () => fail(new EngineError('timeout', `Hijack of ${options.path} timed out`)),
        timeoutMs,
      );
      const fail = (error: EngineError): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      socket.on('error', (error) =>
        fail(new EngineError(socketErrorKind(error), error.message, { cause: error })),
      );
      socket.on('close', () =>
        fail(new EngineError('unreachable', 'Engine closed the connection')),
      );
      const onData = (chunk: Buffer): void => {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) {
          if (head.length > 64 * 1024)
            fail(new EngineError('protocol', 'Response headers too large'));
          return;
        }
        socket.off('data', onData);
        const headerText = head.subarray(0, end).toString('latin1');
        const rest = head.subarray(end + 4);
        const statusLine = headerText.split('\r\n')[0] ?? '';
        const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(statusLine)?.[1] ?? 0);
        if (status === 101 || status === 200) {
          settled = true;
          clearTimeout(timer);
          socket.removeAllListeners('error');
          socket.removeAllListeners('close');
          socket.pause();
          if (rest.length > 0) socket.unshift(rest);
          resolve(socket);
          return;
        }
        // An error: read the rest of the body for its message.
        const length = Number(/\r\ncontent-length:\s*(\d+)/i.exec(headerText)?.[1] ?? rest.length);
        let body = rest;
        const finish = (): void =>
          fail(
            new EngineError(
              status === 0 ? 'protocol' : kindForStatus(status),
              engineMessage(body),
              {
                status,
              },
            ),
          );
        if (body.length >= length) {
          finish();
          return;
        }
        socket.on('data', (more: Buffer) => {
          body = Buffer.concat([body, more]);
          if (body.length >= length) finish();
        });
        socket.on('end', finish);
      };
      socket.on('data', onData);
      socket.on('connect', () => {
        const prefix = this.apiVersion === null ? '' : `/v${this.apiVersion}`;
        const lines = [
          `POST ${prefix}${options.path} HTTP/1.1`,
          'Host: engine',
          'Connection: Upgrade',
          'Upgrade: tcp',
          ...(encoded
            ? [`Content-Type: ${encoded.type}`, `Content-Length: ${encoded.data.length}`]
            : ['Content-Length: 0']),
          '',
          '',
        ];
        socket.write(lines.join('\r\n'));
        if (encoded) socket.write(encoded.data);
      });
    });
  }

  // --- System --------------------------------------------------------------------------------

  async ping(timeoutMs = 3000): Promise<void> {
    await this.call({ method: 'GET', path: '/_ping', unversioned: true, timeoutMs });
  }

  version(timeoutMs = 5000): Promise<EngineVersion> {
    return this.json(
      { method: 'GET', path: '/version', unversioned: true, timeoutMs },
      VersionSchema,
    );
  }

  info(timeoutMs = 10_000): Promise<EngineInfo> {
    return this.json({ method: 'GET', path: '/info', timeoutMs }, InfoSchema);
  }

  // --- Images --------------------------------------------------------------------------------

  async imageExists(reference: string): Promise<boolean> {
    const response = await this.request({
      method: 'GET',
      path: `/images/${encodeURIComponent(reference)}/json`,
    });
    if (response.status === 404) return false;
    if (response.status >= 400) {
      throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
        status: response.status,
      });
    }
    return true;
  }

  /**
   * Pulls an image, reporting progress. A digest reference (`name@sha256:…`) is passed whole;
   * Podman refuses a `tag` parameter next to it.
   */
  pullImage(
    reference: string,
    onProgress: (progress: PullProgress) => void,
    options: { signal?: AbortSignal; idleTimeoutMs?: number } = {},
  ): Promise<void> {
    const query: Record<string, string> = {};
    if (reference.includes('@')) query['fromImage'] = reference;
    else {
      const slash = reference.lastIndexOf('/');
      const colon = reference.lastIndexOf(':');
      if (colon > slash) {
        query['fromImage'] = reference.slice(0, colon);
        query['tag'] = reference.slice(colon + 1);
      } else {
        query['fromImage'] = reference;
        query['tag'] = 'latest';
      }
    }
    const idleTimeoutMs = options.idleTimeoutMs ?? 120_000;
    return new Promise<void>((resolve, reject) => {
      const layers = new Map<string, { current: number; total: number }>();
      let settled = false;
      let lastError: string | null = null;
      let buffer = '';
      let idle: NodeJS.Timeout | undefined;
      const finish = (error: EngineError | null): void => {
        if (settled) return;
        settled = true;
        if (idle) clearTimeout(idle);
        options.signal?.removeEventListener('abort', onAbort);
        if (error) {
          req.destroy();
          reject(error);
        } else resolve();
      };
      const armIdle = (): void => {
        if (idle) clearTimeout(idle);
        idle = setTimeout(
          () => finish(new EngineError('timeout', 'The image download stalled')),
          idleTimeoutMs,
        );
      };
      const onAbort = (): void => finish(new EngineError('cancelled', 'Pull cancelled'));
      options.signal?.addEventListener('abort', onAbort, { once: true });
      const handleLine = (line: string): void => {
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        if (typeof event !== 'object' || event === null) return;
        const record = event as Record<string, unknown>;
        if (typeof record['error'] === 'string') {
          lastError = record['error'];
          return;
        }
        const id = typeof record['id'] === 'string' ? record['id'] : null;
        const detail = record['progressDetail'];
        if (id && typeof detail === 'object' && detail !== null) {
          const current = (detail as Record<string, unknown>)['current'];
          const total = (detail as Record<string, unknown>)['total'];
          if (typeof current === 'number' && typeof total === 'number' && total > 0) {
            layers.set(id, { current: Math.min(current, total), total });
          }
        }
        if (id && record['status'] === 'Pull complete') {
          const layer = layers.get(id);
          if (layer) layer.current = layer.total;
        }
        let current = 0;
        let total = 0;
        for (const layer of layers.values()) {
          current += layer.current;
          total += layer.total;
        }
        onProgress({
          fraction: total > 0 ? current / total : null,
          status: typeof record['status'] === 'string' ? record['status'] : '',
        });
      };
      const req = http.request({
        ...connectOptions(this.endpoint),
        agent: this.#agent,
        method: 'POST',
        path: buildPath(this.apiVersion, { method: 'POST', path: '/images/create', query }),
        headers: { Host: 'engine' },
      });
      req.on('error', (error) =>
        finish(new EngineError(socketErrorKind(error), error.message, { cause: error })),
      );
      req.on('response', (res) => {
        armIdle();
        const status = res.statusCode ?? 0;
        const errorBody: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          armIdle();
          if (status >= 400) {
            errorBody.push(chunk);
            return;
          }
          buffer += chunk.toString('utf8');
          let newline: number;
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (line) handleLine(line);
          }
        });
        res.on('error', (error) =>
          finish(new EngineError('unreachable', error.message, { cause: error })),
        );
        res.on('end', () => {
          if (buffer.trim()) handleLine(buffer.trim());
          if (status >= 400) {
            finish(
              new EngineError(kindForStatus(status), engineMessage(Buffer.concat(errorBody)), {
                status,
              }),
            );
          } else if (lastError !== null) {
            finish(new EngineError('server', lastError));
          } else finish(null);
        });
      });
      req.end();
    });
  }

  async removeImage(reference: string): Promise<void> {
    const response = await this.request({
      method: 'DELETE',
      path: `/images/${encodeURIComponent(reference)}`,
      query: { force: true },
    });
    if (response.status >= 400 && response.status !== 404) {
      throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
        status: response.status,
      });
    }
  }

  // --- Volumes -------------------------------------------------------------------------------

  async createVolume(name: string, labels: Readonly<Record<string, string>>): Promise<void> {
    const response = await this.request({
      method: 'POST',
      path: '/volumes/create',
      body: { Name: name, Labels: labels },
    });
    // Docker returns the existing volume; Podman answers 409 or 500 when it exists.
    if (response.status < 400) return;
    if (await this.volumeExists(name)) return;
    throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
      status: response.status,
    });
  }

  async inspectVolume(name: string): Promise<Volume | null> {
    const response = await this.request({
      method: 'GET',
      path: `/volumes/${encodeURIComponent(name)}`,
    });
    if (response.status === 404) return null;
    if (response.status >= 400) {
      throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
        status: response.status,
      });
    }
    const parsed = VolumeSchema.safeParse(JSON.parse(response.body.toString('utf8')));
    if (!parsed.success) throw new EngineError('protocol', 'Unexpected volume inspect answer');
    return parsed.data;
  }

  async volumeExists(name: string): Promise<boolean> {
    return (await this.inspectVolume(name)) !== null;
  }

  /** Removes a volume; a missing one is fine. Fails with `conflict` while a container uses it. */
  async removeVolume(name: string): Promise<void> {
    const response = await this.request({
      method: 'DELETE',
      path: `/volumes/${encodeURIComponent(name)}`,
      query: { force: true },
    });
    if (response.status >= 400 && response.status !== 404) {
      throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
        status: response.status,
      });
    }
  }

  async listVolumes(labelFilters: readonly string[]): Promise<Volume[]> {
    const result = await this.json(
      {
        method: 'GET',
        path: '/volumes',
        query: { filters: JSON.stringify({ label: labelFilters }) },
      },
      z.looseObject({ Volumes: z.array(VolumeSchema).nullish() }),
    );
    return result.Volumes ?? [];
  }

  // --- Containers ----------------------------------------------------------------------------

  async createContainer(name: string, spec: unknown): Promise<string> {
    const result = await this.json(
      { method: 'POST', path: '/containers/create', query: { name }, body: spec },
      IdSchema,
    );
    return result.Id;
  }

  async inspectContainer(id: string): Promise<ContainerInspect | null> {
    const response = await this.request({
      method: 'GET',
      path: `/containers/${encodeURIComponent(id)}/json`,
    });
    if (response.status === 404) return null;
    if (response.status >= 400) {
      throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
        status: response.status,
      });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body.toString('utf8'));
    } catch (error) {
      throw new EngineError('protocol', 'Invalid container inspect answer', { cause: error });
    }
    const checked = ContainerInspectSchema.safeParse(parsed);
    if (!checked.success)
      throw new EngineError(
        'protocol',
        `Unexpected container inspect answer: ${checked.error.message}`,
      );
    return checked.data;
  }

  async startContainer(id: string): Promise<void> {
    // 304 means it is already running.
    await this.call({
      method: 'POST',
      path: `/containers/${encodeURIComponent(id)}/start`,
      timeoutMs: 60_000,
    });
  }

  async stopContainer(id: string, graceSeconds: number): Promise<void> {
    const response = await this.request({
      method: 'POST',
      path: `/containers/${encodeURIComponent(id)}/stop`,
      query: { t: graceSeconds },
      timeoutMs: (graceSeconds + 30) * 1000,
    });
    if (response.status >= 400 && response.status !== 404 && response.status !== 304) {
      throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
        status: response.status,
      });
    }
  }

  /** Removes a container (forcing it to stop); a missing one is fine. Never removes volumes. */
  async removeContainer(id: string): Promise<void> {
    const response = await this.request({
      method: 'DELETE',
      path: `/containers/${encodeURIComponent(id)}`,
      query: { force: true, v: false },
      timeoutMs: 60_000,
    });
    if (response.status >= 400 && response.status !== 404) {
      throw new EngineError(kindForStatus(response.status), engineMessage(response.body), {
        status: response.status,
      });
    }
  }

  listContainers(labelFilters: readonly string[]): Promise<ContainerSummary[]> {
    return this.json(
      {
        method: 'GET',
        path: '/containers/json',
        query: { all: true, filters: JSON.stringify({ label: labelFilters }) },
      },
      z.array(ContainerSummarySchema),
    );
  }

  /** Saves the container's filesystem as an image (keeps what the bot installed across a recreate). */
  async commitContainer(
    id: string,
    repository: string,
    labels: Readonly<Record<string, string>>,
  ): Promise<void> {
    await this.json(
      {
        method: 'POST',
        path: '/commit',
        query: { container: id, repo: repository, tag: 'latest', pause: true },
        body: { Labels: labels },
        timeoutMs: 10 * 60_000,
      },
      IdSchema,
    );
  }

  stats(id: string): Promise<ContainerStats> {
    return this.json(
      {
        method: 'GET',
        path: `/containers/${encodeURIComponent(id)}/stats`,
        query: { stream: false },
        timeoutMs: 15_000,
      },
      StatsSchema,
    );
  }

  // --- Exec ----------------------------------------------------------------------------------

  async createExec(
    containerId: string,
    spec: {
      cmd: readonly string[];
      env: readonly string[];
      workingDir: string;
      tty: boolean;
      stdin: boolean;
    },
  ): Promise<string> {
    const result = await this.json(
      {
        method: 'POST',
        path: `/containers/${encodeURIComponent(containerId)}/exec`,
        body: {
          AttachStdin: spec.stdin,
          AttachStdout: true,
          AttachStderr: true,
          Tty: spec.tty,
          Cmd: spec.cmd,
          Env: spec.env,
          WorkingDir: spec.workingDir,
        },
      },
      IdSchema,
    );
    return result.Id;
  }

  startExec(execId: string, tty: boolean): Promise<Duplex> {
    return this.hijack({
      path: `/exec/${encodeURIComponent(execId)}/start`,
      body: { Detach: false, Tty: tty },
    });
  }

  inspectExec(execId: string): Promise<ExecInspect> {
    return this.json(
      { method: 'GET', path: `/exec/${encodeURIComponent(execId)}/json` },
      ExecInspectSchema,
    );
  }

  async resizeExec(execId: string, cols: number, rows: number): Promise<void> {
    // Docker answers 200, Podman 201.
    await this.call({
      method: 'POST',
      path: `/exec/${encodeURIComponent(execId)}/resize`,
      query: { h: rows, w: cols },
    });
  }
}
