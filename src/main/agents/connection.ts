import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import { KozmoError, describeError } from '../../shared/errors';
import type { Computer, ComputerProcess, ProcessExit } from '../computers/computer';
import type { AgentLaunch } from '../providers';
import type { ClientTerminals } from './terminals';

/** What the agent can ask of Kozmo while it runs (the client side of ACP). */
export interface ClientHandlers {
  /** Called synchronously, in arrival order, for every `session/update`. */
  onUpdate(notification: acp.SessionNotification): void;
  requestPermission(
    request: acp.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse>;
  readTextFile(request: acp.ReadTextFileRequest): Promise<acp.ReadTextFileResponse>;
  writeTextFile(request: acp.WriteTextFileRequest): Promise<acp.WriteTextFileResponse>;
  /** Any message from the agent (used to reset the inactivity watchdog). */
  onActivity(): void;
}

export interface AgentConnectionOptions {
  computer: Computer;
  launch: AgentLaunch;
  handlers: ClientHandlers;
  terminals: ClientTerminals;
  /** How long `initialize` may take. */
  initializeTimeoutMs: number;
  clientVersion: string;
  log: (message: string) => void;
}

/** Why the connection ended. */
export interface ConnectionEnd {
  exit: ProcessExit | null;
  /** The last lines the agent wrote to stderr, for logs. */
  stderrTail: string;
}

const STDERR_TAIL_CHARS = 8 * 1024;

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Converts an error thrown by a client handler into something the agent understands. */
function toRequestError(error: unknown): acp.RequestError {
  if (error instanceof acp.RequestError) return error;
  if (error instanceof KozmoError) {
    if (error.code === 'FILE_NOT_FOUND') return acp.RequestError.resourceNotFound();
    if (error.code === 'PATH_OUTSIDE_COMPUTER') {
      return acp.RequestError.invalidParams(undefined, 'Path is outside the computer');
    }
    return acp.RequestError.internalError(undefined, error.message);
  }
  return acp.RequestError.internalError();
}

/**
 * One agent process speaking ACP over stdio, started inside a bot's computer.
 */
export class AgentConnection {
  readonly initializeResponse: acp.InitializeResponse;
  /** Resolves once, when the process exits or the connection closes. */
  readonly ended: Promise<ConnectionEnd>;

  readonly #process: ComputerProcess;
  readonly #connection: acp.ClientConnection;
  readonly #terminals: ClientTerminals;
  #alive = true;

  private constructor(
    process: ComputerProcess,
    connection: acp.ClientConnection,
    initializeResponse: acp.InitializeResponse,
    ended: Promise<ConnectionEnd>,
    terminals: ClientTerminals,
  ) {
    this.#process = process;
    this.#connection = connection;
    this.initializeResponse = initializeResponse;
    this.ended = ended;
    this.#terminals = terminals;
    void ended.then(() => {
      this.#alive = false;
    });
  }

  get alive(): boolean {
    return this.#alive;
  }

  get capabilities(): acp.AgentCapabilities {
    return this.initializeResponse.agentCapabilities ?? {};
  }

  static async start(options: AgentConnectionOptions): Promise<AgentConnection> {
    const { computer, launch, handlers, terminals, log } = options;
    const process = await computer.spawn({
      command: launch.command,
      args: launch.args,
      env: launch.env,
    });

    let stderrTail = '';
    process.stderr.setEncoding('utf8');
    process.stderr.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
    });

    const stream = acp.ndJsonStream(
      Writable.toWeb(process.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdout) as ReadableStream<Uint8Array>,
    );

    const guard = <T>(fn: () => Promise<T> | T): Promise<T> => {
      handlers.onActivity();
      return Promise.resolve()
        .then(fn)
        .catch((error: unknown) => {
          log(`Client request failed: ${describeError(error)}`);
          throw toRequestError(error);
        });
    };

    const app = acp
      .client({ name: 'kozmo' })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        handlers.onActivity();
        handlers.onUpdate(params);
      })
      .onRequest(acp.methods.client.session.requestPermission, ({ params, signal }) =>
        guard(() => handlers.requestPermission(params, signal)),
      )
      .onRequest(acp.methods.client.fs.readTextFile, ({ params }) =>
        guard(() => handlers.readTextFile(params)),
      )
      .onRequest(acp.methods.client.fs.writeTextFile, ({ params }) =>
        guard(() => handlers.writeTextFile(params)),
      )
      .onRequest(acp.methods.client.terminal.create, ({ params }) =>
        guard(() => terminals.create(params)),
      )
      .onRequest(acp.methods.client.terminal.output, ({ params }) =>
        guard(() => terminals.output(params)),
      )
      .onRequest(acp.methods.client.terminal.waitForExit, ({ params }) =>
        guard(() => terminals.waitForExit(params)),
      )
      .onRequest(acp.methods.client.terminal.kill, ({ params }) =>
        guard(() => terminals.kill(params)),
      )
      .onRequest(acp.methods.client.terminal.release, ({ params }) =>
        guard(() => terminals.release(params)),
      );

    const connection = app.connect(stream);

    const ended = new Promise<ConnectionEnd>((resolve) => {
      let settled = false;
      const finish = (exit: ProcessExit | null): void => {
        if (settled) return;
        settled = true;
        terminals.releaseAll();
        process.kill();
        connection.close(new KozmoError('AGENT_CRASHED'));
        resolve({ exit, stderrTail });
      };
      void process.exited.then((exit) => finish(exit));
      void connection.closed.then(
        () => finish(null),
        () => finish(null),
      );
    });

    let initializeResponse: acp.InitializeResponse;
    try {
      initializeResponse = await withTimeout(
        Promise.race([
          connection.agent.request(acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              terminal: true,
            },
            clientInfo: { name: 'kozmo', title: 'Kozmo', version: options.clientVersion },
          }),
          ended.then((end): never => {
            throw new KozmoError('AGENT_START_FAILED', undefined, {
              detail: `Agent exited during initialize (${end.exit?.exitCode ?? 'no code'}): ${end.stderrTail}`,
            });
          }),
        ]),
        options.initializeTimeoutMs,
        () => new KozmoError('AGENT_START_FAILED', undefined, { detail: 'initialize timed out' }),
      );
    } catch (error) {
      process.kill();
      connection.close(error);
      if (error instanceof KozmoError) throw error;
      throw new KozmoError('AGENT_START_FAILED', undefined, {
        detail: describeError(error),
        cause: error,
      });
    }
    if (initializeResponse.protocolVersion !== acp.PROTOCOL_VERSION) {
      process.kill();
      connection.close();
      throw new KozmoError(
        'AGENT_PROTOCOL',
        'The bot’s agent program speaks a version of ACP Kozmo does not support.',
        {
          detail: `Protocol version ${initializeResponse.protocolVersion}`,
        },
      );
    }
    return new AgentConnection(process, connection, initializeResponse, ended, terminals);
  }

  get agent(): acp.ClientContext {
    return this.#connection.agent;
  }

  /** Sends `session/cancel`. The agent is expected to end the prompt with `cancelled`. */
  async cancel(sessionId: string): Promise<void> {
    if (!this.#alive) return;
    await this.#connection.agent.notify(acp.methods.agent.session.cancel, { sessionId });
  }

  /** Ends the process and everything it started. */
  kill(): void {
    this.#terminals.releaseAll();
    this.#process.kill();
    this.#connection.close(new KozmoError('CANCELLED'));
  }
}
