import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { KozmoError, describeError } from '../../../shared/errors';
import type { ComputerProgress } from '../../../shared/model';
import { describeEndpoint } from '../engine/endpoint';
import type { EngineConnection } from '../engine/service';
import { ContainerProcess, execToCompletion } from './exec';
import { LABEL, TOOLS_MOUNT, type EngineNames, type ResourceLimits } from './spec';
import { packHostPath } from './tar';
import { withTransientContainer, type TransientContainer } from './transient';

export type ProgressSink = (progress: Omit<ComputerProgress, 'computerId' | 'done'>) => void;

const ManifestSchema = z.looseObject({
  baseImage: z.looseObject({
    name: z.string().min(1),
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  }),
  toolsMount: z.literal(TOOLS_MOUNT),
});

const BootstrapEvent = z.discriminatedUnion('event', [
  z.looseObject({
    event: z.literal('step'),
    id: z.string(),
    label: z.string().optional(),
    index: z.number(),
    total: z.number(),
    state: z.string(),
  }),
  z.looseObject({ event: z.literal('waiting') }),
  z.looseObject({ event: z.literal('done') }),
  z.looseObject({
    event: z.literal('error'),
    step: z.string().optional(),
    tail: z.string().optional(),
  }),
]);

/** Every file of `computer/` but its documentation, in a stable order: what defines the tools volume. */
export function computerFingerprint(computerDir: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string, rel: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const absolute = path.join(dir, name);
      const relative = `${rel}/${name}`;
      if (statSync(absolute).isDirectory()) walk(absolute, relative);
      else if (name.endsWith('.md'))
        continue; // Documentation does not change the volume.
      else {
        hash.update(`${relative}\0`);
        hash.update(readFileSync(absolute));
        hash.update('\0');
      }
    }
  };
  walk(computerDir, '');
  return hash.digest('hex');
}

export interface ToolsVolumeOptions {
  /** The `computer/` folder shipped with the app. */
  computerDir: string;
  names: EngineNames;
  instanceId: string;
  limits: ResourceLimits;
  log: (message: string) => void;
}

/**
 * The shared, read-only tools volume (Node.js, agents, static tools). Prepared once per engine by
 * running `computer/bootstrap.sh` in a short-lived installer container when the volume is new or
 * was made from a different `computer/`. Concurrent requests in this process share one run;
 * concurrent runs from several processes are serialised by the script's own lock.
 */
export class ToolsVolume {
  readonly baseImage: string;
  readonly fingerprint: string;
  readonly #options: ToolsVolumeOptions;
  readonly #ready = new Set<string>();
  readonly #inflight = new Map<string, Promise<void>>();
  /** Installer containers running now. */
  readonly #installers = new Set<TransientContainer>();
  #closed = false;

  constructor(options: ToolsVolumeOptions) {
    this.#options = options;
    const manifest = ManifestSchema.parse(
      JSON.parse(readFileSync(path.join(options.computerDir, 'versions.json'), 'utf8')),
    );
    this.baseImage = `${manifest.baseImage.name}@${manifest.baseImage.digest}`;
    this.fingerprint = computerFingerprint(options.computerDir);
  }

  /** Makes sure the base image and an up-to-date tools volume exist on this engine. */
  ensure(connection: EngineConnection, onProgress: ProgressSink): Promise<void> {
    const key = describeEndpoint(connection.engine.endpoint);
    if (this.#ready.has(key)) return Promise.resolve();
    let run = this.#inflight.get(key);
    if (!run) {
      run = this.#ensure(connection, onProgress)
        .then(() => {
          this.#ready.add(key);
        })
        .finally(() => this.#inflight.delete(key));
      this.#inflight.set(key, run);
    }
    return run;
  }

  /**
   * Stops preparing for good (the app quits): removes the installers running now, which ends
   * their bootstrap where it is, and refuses new runs. The bootstrap is resumable, so the next
   * start of the app carries on from what is complete, without downloading it again.
   */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#installers].map((installer) => installer.remove()));
  }

  /** Whether `close()` was called (read through a call: it changes while preparations await). */
  isClosed(): boolean {
    return this.#closed;
  }

  /** Forgets that the volume was ready (after the engine changed or the volume was removed). */
  invalidate(): void {
    this.#ready.clear();
  }

  async ensureImage(
    connection: EngineConnection,
    image: string,
    onProgress: ProgressSink,
  ): Promise<void> {
    if (await connection.client.imageExists(image)) return;
    onProgress({ step: 'image', label: 'Downloading the computer’s base system', fraction: 0 });
    let last = 0;
    try {
      await connection.client.pullImage(image, (p) => {
        const now = Date.now();
        if (now - last < 250) return;
        last = now;
        onProgress({
          step: 'image',
          label: 'Downloading the computer’s base system',
          fraction: p.fraction,
        });
      });
    } catch (error) {
      throw new KozmoError(
        'COMPUTER_UNAVAILABLE',
        'Kozmo could not download the computer’s base system. Check the internet connection and try again.',
        { detail: describeError(error), cause: error },
      );
    }
  }

  async #ensure(connection: EngineConnection, onProgress: ProgressSink): Promise<void> {
    if (this.#closed) throw new KozmoError('APP_CLOSING');
    try {
      await this.#prepare(connection, onProgress);
    } catch (error) {
      // Whatever failed once the installer was taken away is the quit, not a real problem.
      if (this.isClosed()) throw new KozmoError('APP_CLOSING', undefined, { cause: error });
      throw error;
    }
  }

  async #prepare(connection: EngineConnection, onProgress: ProgressSink): Promise<void> {
    const { names, log } = this.#options;
    await this.ensureImage(connection, this.baseImage, onProgress);
    await connection.client.createVolume(names.tools, names.labels('tools'));
    onProgress({ step: 'tools', label: 'Checking the bots’ tools', fraction: null });
    await withTransientContainer(
      connection,
      {
        names,
        role: 'installer',
        image: this.baseImage,
        instanceId: this.#options.instanceId,
        toolsReadOnly: false,
        useTini: false,
        limits: this.#options.limits,
        log,
      },
      async (installer) => {
        this.#installers.add(installer);
        try {
          await this.#install(installer, connection, onProgress);
        } finally {
          this.#installers.delete(installer);
        }
      },
    );
  }

  async #install(
    installer: TransientContainer,
    connection: EngineConnection,
    onProgress: ProgressSink,
  ): Promise<void> {
    const { names, log } = this.#options;
    if (this.#closed) throw new KozmoError('APP_CLOSING');
    const target = installer.target;
    const current = await execToCompletion(target, {
      command: 'cat',
      args: [`${TOOLS_MOUNT}/.kozmo-fingerprint`],
      env: {},
      cwd: '/',
    });
    const pruneAllowed = !(await this.#computersRunning(connection));
    if (current.exitCode === 0 && current.stdout.trim() === this.fingerprint) {
      const pending = await execToCompletion(target, {
        command: 'test',
        args: ['-e', `${TOOLS_MOUNT}/.prune-pending`],
        env: {},
        cwd: '/',
      });
      if (pending.exitCode === 0 && pruneAllowed) {
        await this.#upload(target);
        await this.#bootstrap(target, ['--prune-only'], onProgress);
      }
      return;
    }
    log(`Preparing the tools volume ${names.tools} (fingerprint ${this.fingerprint.slice(0, 12)})`);
    onProgress({ step: 'tools', label: 'Installing the bots’ tools', fraction: 0 });
    await this.#upload(target);
    await this.#bootstrap(target, pruneAllowed ? [] : ['--no-prune'], onProgress);
    const written = await execToCompletion(target, {
      command: '/bin/sh',
      args: [
        '-c',
        `printf %s "$1" > ${TOOLS_MOUNT}/.kozmo-fingerprint.tmp && mv -f ${TOOLS_MOUNT}/.kozmo-fingerprint.tmp ${TOOLS_MOUNT}/.kozmo-fingerprint`,
        'sh',
        this.fingerprint,
      ],
      env: {},
      cwd: '/',
    });
    if (written.exitCode !== 0) {
      throw new KozmoError('COMPUTER_UNAVAILABLE', undefined, {
        detail: `Could not record the tools fingerprint: ${written.stderr}`,
      });
    }
  }

  async #computersRunning(connection: EngineConnection): Promise<boolean> {
    const containers = await connection.client.listContainers([`${LABEL.role}=computer`]);
    return containers.some(
      (c) =>
        c.State === 'running' &&
        (c.Names ?? []).some((n) => n.replace(/^\//, '').startsWith(this.#options.names.prefix)),
    );
  }

  async #upload(target: Parameters<typeof execToCompletion>[0]): Promise<void> {
    const result = await execToCompletion(
      target,
      {
        command: 'tar',
        args: ['-x', '--no-same-owner', '-C', '/tmp', '-f', '-'],
        env: {},
        cwd: '/',
      },
      {
        stdinData: Readable.from(packHostPath(this.#options.computerDir, 'kozmo-computer')),
        timeoutMs: 120_000,
      },
    );
    if (result.exitCode !== 0) {
      throw new KozmoError('COMPUTER_UNAVAILABLE', undefined, {
        detail: `Could not copy computer/: ${result.stderr}`,
      });
    }
  }

  async #bootstrap(
    target: Parameters<typeof execToCompletion>[0],
    args: readonly string[],
    onProgress: ProgressSink,
  ): Promise<void> {
    const proc = await ContainerProcess.start(target, {
      command: '/bin/bash',
      args: ['/tmp/kozmo-computer/bootstrap.sh', '--dest', TOOLS_MOUNT, ...args],
      env: {},
      cwd: '/',
    });
    proc.stdin.end();
    let buffer = '';
    const outcome: { failure: string | null; done: boolean } = { failure: null, done: false };
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000);
    });
    proc.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith('KOZMO ')) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line.slice('KOZMO '.length));
        } catch {
          continue;
        }
        const event = BootstrapEvent.safeParse(parsed);
        if (!event.success) continue;
        const e = event.data;
        if (e.event === 'step' && e.state === 'begin') {
          onProgress({
            step: 'tools',
            label: `Installing the bots’ tools: ${(e.label ?? e.id).slice(0, 80)} (${e.index} of ${e.total})`,
            fraction: e.total > 0 ? Math.min(1, (e.index - 1) / e.total) : null,
          });
        } else if (e.event === 'waiting') {
          onProgress({
            step: 'tools',
            label: 'Waiting for another preparation of the tools to finish',
            fraction: null,
          });
        } else if (e.event === 'error') {
          outcome.failure = `${e.step ?? '?'}: ${e.tail ?? ''}`;
        } else if (e.event === 'done') {
          outcome.done = true;
        }
      }
    });
    const timer = setTimeout(() => proc.kill(), 60 * 60_000);
    const exit = await proc.exited;
    clearTimeout(timer);
    if (exit.exitCode !== 0 || !outcome.done) {
      throw new KozmoError(
        'COMPUTER_UNAVAILABLE',
        'Kozmo could not install the bots’ tools. Check the internet connection and try again.',
        {
          detail: `bootstrap exited ${exit.exitCode ?? exit.signal}: ${outcome.failure ?? ''} ${stderr}`,
        },
      );
    }
    onProgress({ step: 'tools', label: 'The bots’ tools are ready', fraction: 1 });
  }
}
