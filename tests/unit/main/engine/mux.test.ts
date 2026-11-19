import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  FrameDecoder,
  MAX_FRAME_BYTES,
  demultiplex,
  encodeFrame,
} from '../../../../src/main/computers/engine/mux';

describe('the multiplexed stream decoder', () => {
  const stream = Buffer.concat([
    encodeFrame(1, 'hello '),
    encodeFrame(2, Buffer.from([0x45, 0x0a])),
    encodeFrame(1, ''),
    encodeFrame(1, 'world'),
    encodeFrame(3, 'engine error'),
  ]);

  it('decodes frames whatever the chunk boundaries', () => {
    for (let size = 1; size <= stream.length; size++) {
      const decoder = new FrameDecoder();
      const frames = [];
      for (let offset = 0; offset < stream.length; offset += size) {
        frames.push(...decoder.push(stream.subarray(offset, offset + size)));
      }
      expect(frames.map((f) => `${f.stream}:${f.data.toString()}`)).toEqual([
        '1:hello ',
        '2:E\n',
        '1:',
        '1:world',
        '3:engine error',
      ]);
      expect(decoder.bufferedBytes).toBe(0);
    }
  });

  it('matches the raw bytes the research recorded for a stderr frame', () => {
    const frames = new FrameDecoder().push(Buffer.from([2, 0, 0, 0, 0, 0, 0, 2, 0x45, 0x0a]));
    expect(frames).toEqual([{ stream: 2, data: Buffer.from('E\n') }]);
  });

  it('rejects malformed and oversized frames instead of buffering forever', () => {
    expect(() => new FrameDecoder().push(Buffer.from([1, 9, 0, 0, 0, 0, 0, 1, 65]))).toThrow(
      /Malformed/,
    );
    expect(() => new FrameDecoder().push(Buffer.from([7, 0, 0, 0, 0, 0, 0, 1, 65]))).toThrow(
      /Malformed/,
    );
    const big = Buffer.alloc(8);
    big[0] = 1;
    big.writeUInt32BE(MAX_FRAME_BYTES + 1, 4);
    expect(() => new FrameDecoder().push(big)).toThrow(/Frame of/);
  });

  it('splits a socket into stdout and stderr streams that end with it', async () => {
    const source = new PassThrough();
    const { stdout, stderr } = demultiplex(source);
    const out: string[] = [];
    const err: string[] = [];
    stdout.on('data', (c: Buffer) => out.push(c.toString()));
    stderr.on('data', (c: Buffer) => err.push(c.toString()));
    source.write(stream.subarray(0, 5));
    source.end(stream.subarray(5));
    await Promise.all([
      new Promise((r) => stdout.on('end', r)),
      new Promise((r) => stderr.on('end', r)),
    ]);
    expect(out.join('')).toBe('hello world');
    expect(err.join('')).toBe('E\nengine error');
  });

  it('destroys both streams on a broken stream', async () => {
    const source = new PassThrough();
    const { stdout, stderr } = demultiplex(source);
    const errors: unknown[] = [];
    stdout.on('error', (e) => errors.push(e));
    stderr.on('error', (e) => errors.push(e));
    source.write(Buffer.from([9, 9, 9, 9, 0, 0, 0, 0]));
    await new Promise((r) => setTimeout(r, 10));
    expect(errors).toHaveLength(2);
  });
});
