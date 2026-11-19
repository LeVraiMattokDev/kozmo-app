// Starts an ACP agent inside a container through an engine exec (piped stdio, no TTY) and returns
// an @agentclientprotocol/sdk client connection to it, with a transcript of every JSON-RPC line.
import * as acp from '@agentclientprotocol/sdk';
import { demux } from './engine.mjs';

export async function startAgent(engine, containerId, cmd, { env = [], workdir = '/root/work', onPermission, onUpdate } = {}) {
  const t0 = performance.now();
  const { execId, socket } = await engine.execStream(containerId, cmd, { tty: false, env, workdir });
  const transcript = [];
  const state = { stderr: '', permissionRequests: [], elicitations: [], updates: [] };
  const input = new ReadableStream({
    start(ctrl) {
      let line = '';
      demux(
        socket,
        (s, chunk) => {
          if (s === 'stderr') return void (state.stderr += chunk.toString());
          line += chunk.toString();
          let i;
          while ((i = line.indexOf('\n')) >= 0) {
            const l = line.slice(0, i);
            line = line.slice(i + 1);
            try {
              transcript.push({ dir: 'in', t: Math.round(performance.now() - t0), msg: JSON.parse(l) });
            } catch {
              transcript.push({ dir: 'in', t: Math.round(performance.now() - t0), raw: l });
            }
          }
          ctrl.enqueue(new Uint8Array(chunk));
        },
        () => {
          try {
            ctrl.close();
          } catch {}
        },
      );
    },
  });
  const output = new WritableStream({
    write(chunk) {
      for (const l of Buffer.from(chunk).toString().split('\n').filter(Boolean)) transcript.push({ dir: 'out', t: Math.round(performance.now() - t0), msg: JSON.parse(l) });
      return new Promise((res, rej) => socket.write(chunk, (err) => (err ? rej(err) : res())));
    },
  });
  const app = acp
    .client({ name: 'kozmo-research' })
    .onRequest('session/request_permission', async ({ params }) => {
      state.permissionRequests.push(params);
      if (onPermission) return onPermission(params);
      return { outcome: { outcome: 'cancelled' } };
    })
    .onRequest('elicitation/create', ({ params }) => {
      state.elicitations.push(params);
      return { action: 'cancel' };
    })
    .onNotification('session/update', ({ params }) => {
      state.updates.push(params.update);
      onUpdate && onUpdate(params.update);
    });
  const conn = app.connect(acp.ndJsonStream(output, input));
  const ctx = conn.agent;
  const request = (method, params, ms = 60000) =>
    Promise.race([ctx.request(method, params), new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms} ms: ${method}`)), ms))]);
  const initialize = () =>
    request('initialize', {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true }, elicitation: { form: {}, url: {} } },
      clientInfo: { name: 'kozmo-research', version: '0.0.0' },
    });
  // Close stdin, give the agent 3 s to exit, then kill it by pid inside the container.
  const stop = async () => {
    socket.end();
    await new Promise((r) => setTimeout(r, 3000));
    const info = await engine.execInspect(execId);
    const exitedOnEof = !info.Running;
    if (info.Running) await engine.exec(containerId, ['sh', '-c', `kill -TERM ${info.Pid}; sleep 1; kill -KILL ${info.Pid} 2>/dev/null; true`]);
    socket.destroy();
    conn.close();
    return { exitedOnEof, exitCode: info.ExitCode };
  };
  return { request, initialize, stop, state, transcript, execId };
}

export const errInfo = (err) => ({ message: String(err.message).slice(0, 400), code: err.code, data: err.data });
