import { PassThrough, type Readable } from 'node:stream';
import { EngineError } from './errors';

/** One frame of Docker's multiplexed stream: 1 is stdout, 2 is stderr (3 is the engine's own errors). */
export interface Frame {
  stream: number;
  data: Buffer;
}

/** Frames larger than this are treated as a broken stream rather than buffered forever. */
export const MAX_FRAME_BYTES = 64 * 1024 * 1024;

/**
 * Decodes the stream an exec without TTY produces: frames of an 8-byte header
 * `[stream, 0, 0, 0, size (uint32 big-endian)]` followed by `size` bytes. Chunks may split
 * headers and payloads anywhere.
 */
export class FrameDecoder {
  #pending: Buffer[] = [];
  #pendingBytes = 0;

  /** Feeds bytes; returns every frame completed by them, in order. */
  push(chunk: Buffer): Frame[] {
    if (chunk.length > 0) {
      this.#pending.push(chunk);
      this.#pendingBytes += chunk.length;
    }
    const frames: Frame[] = [];
    for (;;) {
      if (this.#pendingBytes < 8) break;
      const head = this.#peek(8);
      const stream = head[0] ?? 0;
      if (head[1] !== 0 || head[2] !== 0 || head[3] !== 0 || stream > 3) {
        throw new EngineError('protocol', 'Malformed frame header in an exec stream');
      }
      const size = head.readUInt32BE(4);
      if (size > MAX_FRAME_BYTES) throw new EngineError('protocol', `Frame of ${size} bytes`);
      if (this.#pendingBytes < 8 + size) break;
      const whole = this.#take(8 + size);
      frames.push({ stream, data: whole.subarray(8) });
    }
    return frames;
  }

  /** Bytes received that do not form a complete frame yet. */
  get bufferedBytes(): number {
    return this.#pendingBytes;
  }

  #peek(n: number): Buffer {
    if ((this.#pending[0]?.length ?? 0) < n) this.#pending = [Buffer.concat(this.#pending)];
    return (this.#pending[0] ?? Buffer.alloc(0)).subarray(0, n);
  }

  #take(n: number): Buffer {
    const all =
      this.#pending.length === 1
        ? (this.#pending[0] ?? Buffer.alloc(0))
        : Buffer.concat(this.#pending);
    const out = all.subarray(0, n);
    const rest = all.subarray(n);
    this.#pending = rest.length > 0 ? [rest] : [];
    this.#pendingBytes = rest.length;
    return out;
  }
}

/** Encodes one frame (used by tests and fakes). */
export function encodeFrame(stream: number, data: Buffer | string): Buffer {
  const payload = typeof data === 'string' ? Buffer.from(data) : data;
  const head = Buffer.alloc(8);
  head[0] = stream;
  head.writeUInt32BE(payload.length, 4);
  return Buffer.concat([head, payload]);
}

/** What each of the two streams buffers before the socket is paused. */
const HIGH_WATER_MARK = 1024 * 1024;

/**
 * Splits a multiplexed stream into stdout and stderr streams. Both end when the source ends;
 * a malformed stream destroys both with the error. The source is paused while either stream is
 * full and nobody reads it, so a program that floods its output is slowed down instead of
 * filling Kozmo's memory.
 */
export function demultiplex(source: Readable): { stdout: PassThrough; stderr: PassThrough } {
  const stdout = new PassThrough({ highWaterMark: HIGH_WATER_MARK });
  const stderr = new PassThrough({ highWaterMark: HIGH_WATER_MARK });
  const decoder = new FrameDecoder();
  const full = new Set<PassThrough>();
  const release = (sink: PassThrough): void => {
    if (full.delete(sink) && full.size === 0) source.resume();
  };
  for (const sink of [stdout, stderr]) {
    sink.on('drain', () => release(sink));
    // A stream nobody will ever read again must not hold the socket back.
    sink.on('close', () => release(sink));
  }
  source.on('data', (chunk: Buffer) => {
    let frames: Frame[];
    try {
      frames = decoder.push(chunk);
    } catch (error) {
      source.destroy();
      stdout.destroy(error as Error);
      stderr.destroy(error as Error);
      return;
    }
    for (const frame of frames) {
      const sink =
        frame.stream === 1 ? stdout : frame.stream === 2 || frame.stream === 3 ? stderr : null;
      if (!sink || sink.destroyed || sink.writableEnded) continue;
      if (!sink.write(frame.data)) {
        full.add(sink);
        source.pause();
      }
    }
  });
  const end = (): void => {
    if (!stdout.writableEnded) stdout.end();
    if (!stderr.writableEnded) stderr.end();
  };
  source.on('end', end);
  source.on('close', end);
  source.on('error', end);
  return { stdout, stderr };
}
