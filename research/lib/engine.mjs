// Minimal Docker-compatible engine client over a Unix socket, using only node:http.
// It exists to prove that Kozmo needs no native module (and no dockerode) to drive
// Docker Engine or Podman: JSON calls, hijacked exec streams, the 8-byte stdout/stderr
// multiplexing, archive upload/download and stats are all plain HTTP.
//
// Usage: import { connect } from './lib/engine.mjs'; const e = await connect('docker'|'podman'|socketPath)

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

export const API = 'v1.41'; // Highest version both Docker 26 (1.45) and Podman 5 compat (1.41) accept.

export function socketFor(name) {
  if (name === 'docker') return process.env.DOCKER_SOCK || '/var/run/docker.sock';
  if (name === 'podman') return path.join(process.env.XDG_RUNTIME_DIR || `/run/user/${os.userInfo().uid}`, 'kozmo-research-podman.sock');
  return name;
}

// Starts `podman system service` on our own socket if it is not already answering.
// Returns a stop() function (a no-op when the service was already running).
export async function ensurePodmanService() {
  const sock = socketFor('podman');
  if (await ping(sock)) return () => {};
  const child = spawn('podman', ['system', 'service', '--time=0', `unix://${sock}`], { stdio: 'ignore', detached: false });
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await ping(sock)) return () => child.kill('SIGTERM');
  }
  child.kill('SIGKILL');
  throw new Error('podman system service did not come up');
}

async function ping(sock) {
  if (!fs.existsSync(sock)) return false;
  try {
    const e = new Engine(sock);
    const r = await e.raw('GET', '/_ping');
    return r.status === 200;
  } catch {
    return false;
  }
}

export async function connect(name) {
  const e = new Engine(socketFor(name));
  e.name = name;
  e.version = await e.json('GET', '/version');
  e.isPodman = (e.version.Components || []).some((c) => /podman/i.test(c.Name));
  return e;
}

export class Engine {
  constructor(socketPath) {
    this.socketPath = socketPath;
  }

  // One HTTP request; resolves { status, headers, body: Buffer }.
  raw(method, urlPath, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      const req = http.request(
        {
          socketPath: this.socketPath,
          method,
          path: urlPath.startsWith('/_ping') ? urlPath : `/${API}${urlPath}`,
          headers: {
            Host: 'engine',
            ...(payload ? { 'Content-Type': Buffer.isBuffer(body) ? 'application/x-tar' : 'application/json', 'Content-Length': payload.length } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async json(method, urlPath, body) {
    const r = await this.raw(method, urlPath, body);
    const text = r.body.toString('utf8');
    if (r.status >= 400) {
      const err = new Error(`${method} ${urlPath} -> ${r.status}: ${text.trim()}`);
      err.status = r.status;
      throw err;
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  // Pulls an image, calling onProgress(line) for each JSON progress object.
  pull(image, onProgress = () => {}) {
    // A digest reference (name@sha256:...) goes whole into fromImage; name:tag is split.
    let query;
    if (image.includes('@')) query = `fromImage=${encodeURIComponent(image)}`;
    else {
      const [repo, tag = 'latest'] = image.split(/:(?=[^/]+$)/);
      query = `fromImage=${encodeURIComponent(repo)}&tag=${encodeURIComponent(tag)}`;
    }
    return new Promise((resolve, reject) => {
      const req = http.request(
        { socketPath: this.socketPath, method: 'POST', path: `/${API}/images/create?${query}`, headers: { Host: 'engine' } },
        (res) => {
          let buf = '';
          let lastError = null;
          res.on('data', (c) => {
            buf += c;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i).trim();
              buf = buf.slice(i + 1);
              if (!line) continue;
              try {
                const o = JSON.parse(line);
                if (o.error) lastError = o.error;
                onProgress(o);
              } catch {
                lastError = lastError || (res.statusCode >= 400 ? line : null);
              }
            }
          });
          res.on('end', () => (res.statusCode >= 400 || lastError ? reject(new Error(lastError || `pull ${res.statusCode} ${buf}`)) : resolve()));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  async imageExists(image) {
    const r = await this.raw('GET', `/images/${encodeURIComponent(image)}/json`);
    return r.status === 200;
  }

  async ensureImage(image, onProgress) {
    if (!(await this.imageExists(image))) await this.pull(image, onProgress);
  }

  async createVolume(name, labels = {}) {
    return this.json('POST', '/volumes/create', { Name: name, Labels: labels });
  }

  async removeVolume(name) {
    const r = await this.raw('DELETE', `/volumes/${encodeURIComponent(name)}?force=true`);
    return r.status;
  }

  async createContainer(name, spec) {
    return this.json('POST', `/containers/create?name=${encodeURIComponent(name)}`, spec);
  }

  async start(id) {
    const r = await this.raw('POST', `/containers/${id}/start`);
    if (r.status >= 400) throw new Error(`start -> ${r.status} ${r.body}`);
  }

  async stop(id, t = 5) {
    const r = await this.raw('POST', `/containers/${id}/stop?t=${t}`);
    return r.status;
  }

  async remove(id) {
    const r = await this.raw('DELETE', `/containers/${id}?force=true&v=false`);
    return r.status;
  }

  async inspect(id) {
    return this.json('GET', `/containers/${id}/json`);
  }

  async stats(id) {
    return this.json('GET', `/containers/${id}/stats?stream=false`);
  }

  // Creates and starts an exec, returning a hijacked duplex stream.
  // With tty=false the stream is multiplexed (8-byte headers); use demux() on it.
  async execStream(id, cmd, { tty = false, env = [], user, workdir, stdin = true } = {}) {
    const ex = await this.json('POST', `/containers/${id}/exec`, {
      AttachStdin: stdin,
      AttachStdout: true,
      AttachStderr: true,
      Tty: tty,
      Cmd: cmd,
      Env: env,
      ...(user ? { User: user } : {}),
      ...(workdir ? { WorkingDir: workdir } : {}),
    });
    const socket = await new Promise((resolve, reject) => {
      const body = Buffer.from(JSON.stringify({ Detach: false, Tty: tty }));
      const req = http.request({
        socketPath: this.socketPath,
        method: 'POST',
        path: `/${API}/exec/${ex.Id}/start`,
        headers: { Host: 'engine', 'Content-Type': 'application/json', 'Content-Length': body.length, Connection: 'Upgrade', Upgrade: 'tcp' },
      });
      req.on('upgrade', (res, sock, head) => {
        if (head && head.length) sock.unshift(head);
        resolve(sock);
      });
      // Some engines answer 200 with a raw stream instead of 101; treat the response socket as the stream.
      req.on('response', (res) => {
        if (res.statusCode >= 400) {
          let t = '';
          res.on('data', (c) => (t += c));
          res.on('end', () => reject(new Error(`exec start ${res.statusCode}: ${t}`)));
          return;
        }
        resolve(Object.assign(res.socket, { _viaResponse: res }));
      });
      req.on('error', reject);
      req.end(body);
    });
    return { execId: ex.Id, socket };
  }

  async execInspect(execId) {
    return this.json('GET', `/exec/${execId}/json`);
  }

  async execResize(execId, cols, rows) {
    const r = await this.raw('POST', `/exec/${execId}/resize?h=${rows}&w=${cols}`);
    return r.status;
  }

  // Runs a command to completion; returns { code, stdout, stderr }.
  async exec(id, cmd, opts = {}) {
    const { execId, socket } = await this.execStream(id, cmd, { ...opts, tty: false, stdin: opts.input !== undefined });
    const out = { stdout: [], stderr: [] };
    const done = new Promise((resolve) => {
      demux(socket, (s, chunk) => {
        out[s].push(chunk);
        if (opts.onData) opts.onData(s, chunk);
      }, resolve);
    });
    if (opts.input !== undefined) {
      socket.write(opts.input);
      // Half-close so the process sees EOF on stdin.
      socket.end();
    }
    await done;
    let info = await this.execInspect(execId);
    for (let i = 0; info.Running && i < 50; i++) {
      await new Promise((r) => setTimeout(r, 50));
      info = await this.execInspect(execId);
    }
    return { code: info.ExitCode, stdout: Buffer.concat(out.stdout).toString(), stderr: Buffer.concat(out.stderr).toString() };
  }

  // Uploads a tar archive into a directory of the container.
  async putArchive(id, dir, tarBuffer) {
    const r = await this.raw('PUT', `/containers/${id}/archive?path=${encodeURIComponent(dir)}`, tarBuffer);
    if (r.status >= 400) throw new Error(`putArchive ${r.status}: ${r.body}`);
  }

  async getArchive(id, p) {
    const r = await this.raw('GET', `/containers/${id}/archive?path=${encodeURIComponent(p)}`);
    if (r.status >= 400) throw new Error(`getArchive ${r.status}: ${r.body}`);
    return { tar: r.body, stat: r.headers['x-docker-container-path-stat'] ? JSON.parse(Buffer.from(r.headers['x-docker-container-path-stat'], 'base64').toString()) : null };
  }

  async listContainers(prefix) {
    const all = await this.json('GET', '/containers/json?all=true');
    return all.filter((c) => c.Names.some((n) => n.replace(/^\//, '').startsWith(prefix)));
  }

  async listVolumes(prefix) {
    const r = await this.json('GET', '/volumes');
    return (r.Volumes || []).filter((v) => v.Name.startsWith(prefix));
  }
}

// Splits Docker's multiplexed exec stream: [stream(1), 0,0,0, size(4, BE)] + payload.
// stream 1 = stdout, 2 = stderr.
export function demux(socket, onChunk, onEnd) {
  let buf = Buffer.alloc(0);
  socket.on('data', (c) => {
    buf = Buffer.concat([buf, c]);
    while (buf.length >= 8) {
      const size = buf.readUInt32BE(4);
      if (buf.length < 8 + size) break;
      const type = buf[0];
      const payload = buf.subarray(8, 8 + size);
      buf = buf.subarray(8 + size);
      onChunk(type === 2 ? 'stderr' : 'stdout', payload);
    }
  });
  let ended = false;
  const end = () => {
    if (!ended) {
      ended = true;
      onEnd && onEnd();
    }
  };
  socket.on('end', end);
  socket.on('close', end);
}

// --- Minimal ustar writer/reader, enough for files and directories. ---
export function tar(entries) {
  // entries: [{ name, data?: Buffer|string, mode?, type?: 'file'|'dir', uid?, gid? }]
  const blocks = [];
  for (const e of entries) {
    const data = e.type === 'dir' ? Buffer.alloc(0) : Buffer.from(e.data ?? '');
    const h = Buffer.alloc(512);
    h.write(e.name + (e.type === 'dir' && !e.name.endsWith('/') ? '/' : ''), 0, 100);
    h.write(((e.mode ?? (e.type === 'dir' ? 0o755 : 0o644)).toString(8)).padStart(7, '0') + '\0', 100);
    h.write((e.uid ?? 0).toString(8).padStart(7, '0') + '\0', 108);
    h.write((e.gid ?? 0).toString(8).padStart(7, '0') + '\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
    h.write('        ', 148);
    h.write(e.type === 'dir' ? '5' : '0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

export function untar(buf) {
  const out = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.subarray(0, 100).toString().replace(/\0.*$/s, '');
    const prefix = h.subarray(345, 500).toString().replace(/\0.*$/s, '');
    const size = parseInt(h.subarray(124, 136).toString().replace(/\0.*$/s, '').trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const uid = parseInt(h.subarray(108, 116).toString().replace(/\0.*$/s, '').trim() || '0', 8);
    const mode = parseInt(h.subarray(100, 108).toString().replace(/\0.*$/s, '').trim() || '0', 8);
    off += 512;
    out.push({ name: prefix ? `${prefix}/${name}` : name, type, size, uid, mode, data: buf.subarray(off, off + size) });
    off += Math.ceil(size / 512) * 512;
  }
  return out;
}

export function stripAnsi(s) {
  return s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -\/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-Za-z]/g, '')
    .replace(/\x1b[=>78]/g, '')
    .replace(/\r(?!\n)/g, '\n');
}
