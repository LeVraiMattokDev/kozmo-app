import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EngineClient } from '../../../../src/main/computers/engine/client';
import { EngineError, toKozmoError } from '../../../../src/main/computers/engine/errors';
import { demultiplex, encodeFrame } from '../../../../src/main/computers/engine/mux';
import { removeDir } from '../harness';

const servers: (http.Server | net.Server)[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) removeDir(d);
});

function socketPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kozmo-client-'));
  dirs.push(dir);
  return path.join(dir, 's.sock');
}

async function serve(handler: http.RequestListener): Promise<EngineClient> {
  const file = socketPath();
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(file, r));
  return new EngineClient({ kind: 'unix', path: file }, '1.45');
}

describe.skipIf(process.platform === 'win32')('the engine client', () => {
  it('prefixes the API version and maps HTTP errors to typed errors', async () => {
    const seen: string[] = [];
    const client = await serve((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url?.startsWith('/v1.45/containers/missing')) {
        res.statusCode = 404;
        {
          res.end(JSON.stringify({ message: 'No such container: missing' }));
          return;
        }
      }
      if (req.url?.startsWith('/v1.45/containers/create')) {
        res.statusCode = 409;
        {
          res.end(JSON.stringify({ message: 'name in use' }));
          return;
        }
      }
      res.statusCode = 500;
      res.end('boom');
    });
    expect(await client.inspectContainer('missing')).toBeNull();
    await expect(client.createContainer('taken', {})).rejects.toMatchObject({
      kind: 'conflict',
      status: 409,
      message: 'name in use',
    });
    await expect(client.startContainer('x')).rejects.toMatchObject({
      kind: 'server',
      message: 'boom',
    });
    expect(seen[1]).toBe('POST /v1.45/containers/create?name=taken');
    client.close();
  });

  it('times out, and reports an engine that is not there', async () => {
    const slow = await serve(() => undefined);
    await expect(slow.ping(100)).rejects.toMatchObject({ kind: 'timeout' });
    slow.close();
    const nobody = new EngineClient({
      kind: 'unix',
      path: path.join(tmpdir(), `kozmo-nobody-${process.pid}.sock`),
    });
    const error = await nobody.ping(500).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect(toKozmoError(error).code).toBe('ENGINE_MISSING');
  });

  it('aggregates pull progress and reports an error inside the stream', async () => {
    const client = await serve((req, res) => {
      if (req.url?.includes('fromImage=ok')) {
        res.write(
          JSON.stringify({
            status: 'Downloading',
            id: 'a',
            progressDetail: { current: 50, total: 100 },
          }) + '\n',
        );
        res.write(
          JSON.stringify({
            status: 'Downloading',
            id: 'b',
            progressDetail: { current: 0, total: 100 },
          }) + '\n',
        );
        res.end(JSON.stringify({ status: 'Pull complete', id: 'a', progressDetail: {} }) + '\n');
        return;
      }
      res.end(JSON.stringify({ error: 'manifest unknown' }) + '\n');
    });
    const fractions: (number | null)[] = [];
    await client.pullImage('ok:1', (p) => fractions.push(p.fraction));
    expect(fractions).toEqual([0.5, 0.25, 0.5]);
    await expect(client.pullImage('bad@sha256:00', () => undefined)).rejects.toMatchObject({
      kind: 'server',
      message: 'manifest unknown',
    });
    client.close();
  });

  it('hijacks an exec stream after a 101 answer, keeping bytes sent with the headers', async () => {
    const file = socketPath();
    const server = net.createServer((socket) => {
      let request = '';
      socket.on('data', (chunk) => {
        request += chunk.toString('latin1');
        if (!request.includes('\r\n\r\n{"Detach":false,"Tty":false}')) return;
        socket.write(
          Buffer.concat([
            Buffer.from(
              'HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.raw-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n',
            ),
            encodeFrame(1, 'early'),
          ]),
        );
        setTimeout(() => socket.end(encodeFrame(2, 'late')), 20);
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(file, r));
    const client = new EngineClient({ kind: 'unix', path: file }, '1.41');
    const stream = await client.startExec('abc', false);
    const { stdout, stderr } = demultiplex(stream);
    const out: string[] = [];
    const err: string[] = [];
    stdout.on('data', (c: Buffer) => out.push(c.toString()));
    stderr.on('data', (c: Buffer) => err.push(c.toString()));
    stream.resume();
    await new Promise((r) => stderr.on('end', r));
    expect(out.join('')).toBe('early');
    expect(err.join('')).toBe('late');
  });

  it('reads the error of a failed hijack', async () => {
    const file = socketPath();
    const server = net.createServer((socket) => {
      socket.once('data', () => {
        const body = JSON.stringify({ message: 'No such exec instance' });
        socket.end(
          `HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
        );
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(file, r));
    const client = new EngineClient({ kind: 'unix', path: file }, '1.41');
    await expect(client.startExec('nope', true)).rejects.toMatchObject({
      kind: 'not-found',
      message: 'No such exec instance',
    });
  });
});
