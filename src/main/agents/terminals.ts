import { RequestError } from '@agentclientprotocol/sdk';
import type * as acp from '@agentclientprotocol/sdk';
import type { Computer, ComputerProcess, ProcessExit } from '../computers/computer';

const DEFAULT_OUTPUT_LIMIT = 1024 * 1024;
/** The most output Kozmo keeps for one terminal, whatever the agent asks for. */
export const MAX_OUTPUT_LIMIT = 4 * 1024 * 1024;
/** The most terminals one agent may have open at once. */
export const MAX_TERMINALS = 32;

interface ClientTerminal {
  process: ComputerProcess;
  output: string;
  truncated: boolean;
  limit: number;
  exit: ProcessExit | null;
}

/** Drops whole characters from the start until `text` fits in `limit` UTF-8 bytes. */
export function keepTail(text: string, limit: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= limit) return { text, truncated: false };
  const bytes = Buffer.from(text, 'utf8');
  let start = bytes.length - limit;
  // Do not start in the middle of a multi-byte character.
  while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  return { text: bytes.subarray(start).toString('utf8'), truncated: true };
}

/**
 * The terminals an agent asks for through ACP (`terminal/*`). Every command runs inside the
 * bot's computer through `Computer.spawn`, never on the host directly.
 */
export class ClientTerminals {
  readonly #computer: Computer;
  readonly #onOutput: (terminalId: string, output: string) => void;
  readonly #terminals = new Map<string, ClientTerminal>();
  #counter = 0;
  /** Terminals being started (they count towards the limit). */
  #starting = 0;

  constructor(computer: Computer, onOutput: (terminalId: string, output: string) => void) {
    this.#computer = computer;
    this.#onOutput = onOutput;
  }

  #get(terminalId: string): ClientTerminal {
    const terminal = this.#terminals.get(terminalId);
    if (!terminal) throw RequestError.resourceNotFound(terminalId);
    return terminal;
  }

  async create(request: acp.CreateTerminalRequest): Promise<acp.CreateTerminalResponse> {
    if (this.#terminals.size + this.#starting >= MAX_TERMINALS) {
      throw RequestError.invalidRequest(
        undefined,
        `At most ${MAX_TERMINALS} terminals may be open at once; release one first.`,
      );
    }
    const cwd = request.cwd ? this.#computer.fromAgentPath(request.cwd) : undefined;
    const env = Object.fromEntries((request.env ?? []).map((v) => [v.name, v.value]));
    this.#starting++;
    let process: ComputerProcess;
    try {
      process = await this.#computer.spawn({
        command: request.command,
        args: request.args ?? [],
        env,
        ...(cwd !== undefined ? { cwd } : {}),
      });
    } finally {
      this.#starting--;
    }
    const terminalId = `term-${++this.#counter}`;
    const terminal: ClientTerminal = {
      process,
      output: '',
      truncated: false,
      limit: Math.min(MAX_OUTPUT_LIMIT, request.outputByteLimit ?? DEFAULT_OUTPUT_LIMIT),
      exit: null,
    };
    this.#terminals.set(terminalId, terminal);
    process.stdin.end();
    const onData = (chunk: Buffer): void => {
      const next = keepTail(terminal.output + chunk.toString('utf8'), terminal.limit);
      terminal.output = next.text;
      terminal.truncated ||= next.truncated;
      this.#onOutput(terminalId, terminal.output);
    };
    process.stdout.on('data', onData);
    process.stderr.on('data', onData);
    void process.exited.then((exit) => {
      terminal.exit = exit;
    });
    return { terminalId };
  }

  output(request: acp.TerminalOutputRequest): acp.TerminalOutputResponse {
    const terminal = this.#get(request.terminalId);
    return {
      output: terminal.output,
      truncated: terminal.truncated,
      exitStatus: terminal.exit
        ? { exitCode: terminal.exit.exitCode, signal: terminal.exit.signal }
        : null,
    };
  }

  async waitForExit(
    request: acp.WaitForTerminalExitRequest,
  ): Promise<acp.WaitForTerminalExitResponse> {
    const exit = await this.#get(request.terminalId).process.exited;
    return { exitCode: exit.exitCode, signal: exit.signal };
  }

  kill(request: acp.KillTerminalRequest): acp.KillTerminalResponse {
    this.#get(request.terminalId).process.kill();
    return {};
  }

  release(request: acp.ReleaseTerminalRequest): acp.ReleaseTerminalResponse {
    const terminal = this.#get(request.terminalId);
    terminal.process.kill();
    this.#terminals.delete(request.terminalId);
    return {};
  }

  /** Kills every terminal (end of the agent process). */
  releaseAll(): void {
    for (const terminal of this.#terminals.values()) terminal.process.kill();
    this.#terminals.clear();
  }
}
