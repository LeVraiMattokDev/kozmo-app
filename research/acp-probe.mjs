// Proves: each agent's ACP entry point starts inside a hardened bot computer through an engine
// exec with piped stdio (no TTY) and speaks ACP with @agentclientprotocol/sdk 2.8.0.
// It performs `initialize`, then `session/new`, a short `session/prompt`, `session/load` of an
// unknown id, and records exactly what each agent answers, signed out and (with --fake-key)
// with an obviously fake API key so that agents that need *some* credential to open a session
// show their modes, models and config options. No real credential is ever used.
//
// Run:  node research/acp-probe.mjs docker|podman [agentId...] [--fake-key]
//        node research/acp-probe.mjs docker codex --auth chat-gpt-device-code
//   --auth <methodId>  call `authenticate` with that method after initialize and record what the
//                      agent does (elicitations, errors). The sign-in is never completed: any
//                      elicitation is answered with "cancel" after it has been recorded.
//   Needs the tools volume from: node research/bootstrap-measure.mjs <engine> --keep
// Writes research/results/acp-<agent>-<signed-out|fake-key>.json (full JSON-RPC transcript).
import fs from 'node:fs';
import path from 'node:path';
import * as acp from '@agentclientprotocol/sdk';
import { connect, ensurePodmanService, demux } from './lib/engine.mjs';
import { PREFIX, REPO, AGENT_ENV, botComputerSpec } from './lib/computer.mjs';

export const AGENTS = {
  claude: { cmd: ['claude-agent-acp'], fakeEnv: ['ANTHROPIC_API_KEY=sk-ant-api03-FAKE-not-a-real-key'] },
  codex: { cmd: ['codex-acp'], fakeEnv: ['OPENAI_API_KEY=sk-FAKE-not-a-real-key'] },
  opencode: { cmd: ['opencode', 'acp'], fakeEnv: ['ANTHROPIC_API_KEY=sk-ant-api03-FAKE-not-a-real-key'] },
  pi: { cmd: ['pi-acp'], fakeEnv: ['ANTHROPIC_API_KEY=sk-ant-api03-FAKE-not-a-real-key'] },
  gemini: { cmd: ['gemini', '--acp'], env: ['NO_BROWSER=true'], fakeEnv: ['GEMINI_API_KEY=FAKE-not-a-real-key'] },
};

const args = process.argv.slice(2);
const engineName = args[0] || 'docker';
const fakeKey = args.includes('--fake-key');
const authIdx = args.indexOf('--auth');
const authMethod = authIdx >= 0 ? args[authIdx + 1] : null;
const only = args.slice(1).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--auth');
const stopService = engineName === 'podman' ? await ensurePodmanService() : () => {};
const e = await connect(engineName);
const outDir = path.join(REPO, 'research/results');
fs.mkdirSync(outDir, { recursive: true });

const HOME = `${PREFIX}home-acp`;
const NAME = `${PREFIX}bot-acp`;
await e.remove(NAME).catch(() => {});
await e.removeVolume(HOME);
await e.createVolume(HOME);
const c = await e.createContainer(NAME, botComputerSpec({ home: HOME, tools: `${PREFIX}tools`, isPodman: e.isPodman, hostname: 'bot-acp' }));
await e.start(c.Id);
await e.exec(c.Id, ['mkdir', '-p', '/root/work']);

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms} ms: ${what}`)), ms))]);

async function probe(id) {
  const def = AGENTS[id];
  const env = [...AGENT_ENV, ...(def.env || []), ...(fakeKey ? def.fakeEnv : [])];
  const t0 = performance.now();
  const { execId, socket } = await e.execStream(c.Id, def.cmd, { tty: false, env, workdir: '/root/work' });
  const transcript = [];
  let stderr = '';
  // stdout -> ReadableStream (ACP), stderr -> log. Tap both directions for the transcript.
  const input = new ReadableStream({
    start(ctrl) {
      let line = '';
      demux(
        socket,
        (s, chunk) => {
          if (s === 'stderr') {
            stderr += chunk.toString();
            return;
          }
          line += chunk.toString();
          let i;
          while ((i = line.indexOf('\n')) >= 0) {
            const l = line.slice(0, i);
            line = line.slice(i + 1);
            try {
              transcript.push({ dir: 'agent->client', t: Math.round(performance.now() - t0), msg: JSON.parse(l) });
            } catch {
              transcript.push({ dir: 'agent->client', t: Math.round(performance.now() - t0), raw: l });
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
      for (const l of Buffer.from(chunk).toString().split('\n').filter(Boolean)) transcript.push({ dir: 'client->agent', t: Math.round(performance.now() - t0), msg: JSON.parse(l) });
      return new Promise((res, rej) => socket.write(chunk, (err) => (err ? rej(err) : res())));
    },
  });
  const permissionRequests = [];
  const elicitations = [];
  const app = acp
    .client({ name: 'kozmo-research' })
    .onRequest('session/request_permission', ({ params }) => {
      permissionRequests.push(params);
      return { outcome: { outcome: 'cancelled' } };
    })
    .onRequest('elicitation/create', ({ params }) => {
      elicitations.push(params);
      return { action: 'cancel' };
    })
    .onRequest('fs/read_text_file', ({ params }) => ({ content: `(probe) ${params.path}` }))
    .onRequest('fs/write_text_file', () => ({}))
    .onNotification('session/update', () => {});
  const result = { agent: id, command: def.cmd.join(' '), engine: `${engineName} ${e.version.Version}`, fakeKey };
  const conn = app.connect(acp.ndJsonStream(output, input));
  const ctx = conn.agent;
  try {
    const init = await withTimeout(
      ctx.request('initialize', {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true, auth: { terminal: true }, elicitation: { form: {}, url: {} } },
        clientInfo: { name: 'kozmo-research', version: '0.0.0' },
      }),
      60000,
      'initialize',
    );
    result.initializeMs = Math.round(performance.now() - t0);
    result.initialize = init;
    if (authMethod) {
      try {
        result.authenticate = await withTimeout(ctx.request('authenticate', { methodId: authMethod }), 30000, 'authenticate');
      } catch (err) {
        result.authenticateError = errInfo(err);
      }
      result.elicitations = elicitations;
    }
    try {
      const s = await withTimeout(ctx.request('session/new', { cwd: '/root/work', mcpServers: [] }), 60000, 'session/new');
      result.sessionNew = s;
      try {
        const p = await withTimeout(ctx.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'Reply with the single word: pong' }] }), 60000, 'session/prompt');
        result.prompt = p;
      } catch (err) {
        result.promptError = errInfo(err);
      }
    } catch (err) {
      result.sessionNewError = errInfo(err);
      // Some agents only use an API key after an explicit `authenticate` with their api-key method.
      const keyMethod = init.authMethods?.find((m) => m.id === 'api-key' || m.id === 'gemini-api-key');
      if (fakeKey && keyMethod && err.code === -32000) {
        try {
          result.authenticateApiKey = await withTimeout(ctx.request('authenticate', { methodId: keyMethod.id }), 30000, 'authenticate');
          const s = await withTimeout(ctx.request('session/new', { cwd: '/root/work', mcpServers: [] }), 60000, 'session/new');
          result.sessionNew = s;
          const p = await withTimeout(ctx.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'Reply with the single word: pong' }] }), 60000, 'session/prompt').catch((e2) => ({ error: errInfo(e2) }));
          result.prompt = p;
        } catch (err2) {
          result.authenticateApiKeyError = errInfo(err2);
        }
      }
    }
    if (init.agentCapabilities?.loadSession) {
      try {
        result.sessionLoadUnknown = await withTimeout(ctx.request('session/load', { sessionId: '00000000-0000-4000-8000-000000000000', cwd: '/root/work', mcpServers: [] }), 30000, 'session/load');
      } catch (err) {
        result.sessionLoadUnknownError = errInfo(err);
      }
    }
  } catch (err) {
    result.initializeError = errInfo(err);
  }
  result.permissionRequests = permissionRequests;
  result.updates = transcript.filter((x) => x.msg?.method === 'session/update').map((x) => x.msg.params.update);
  // Close stdin and see whether the agent exits on its own.
  socket.end();
  await new Promise((r) => setTimeout(r, 3000));
  const info = await e.execInspect(execId);
  result.exitsOnStdinEof = !info.Running;
  result.exitCode = info.ExitCode;
  if (info.Running) await e.exec(c.Id, ['sh', '-c', `kill -TERM ${info.Pid} 2>/dev/null; sleep 1; kill -KILL ${info.Pid} 2>/dev/null; true`]);
  socket.destroy();
  conn.close();
  result.stderr = stderr.slice(0, 4000);
  result.transcript = transcript;
  const file = path.join(outDir, `acp-${engineName === 'docker' ? '' : engineName + '-'}${id}-${authMethod ? 'auth-' + authMethod : fakeKey ? 'fake-key' : 'signed-out'}.json`);
  fs.writeFileSync(file, JSON.stringify(result, null, 2));
  return result;
}

function errInfo(err) {
  return { message: err.message, code: err.code, data: err.data };
}

const summary = {};
for (const id of only.length ? only : Object.keys(AGENTS)) {
  process.stdout.write(`${id}... `);
  const r = await probe(id);
  summary[id] = {
    initMs: r.initializeMs,
    protocolVersion: r.initialize?.protocolVersion,
    agentInfo: r.initialize?.agentInfo,
    authMethods: r.initialize?.authMethods?.map((m) => `${m.id}${m.type ? ` (${m.type})` : ''}`),
    loadSession: r.initialize?.agentCapabilities?.loadSession,
    sessionNew: r.sessionNew ? Object.keys(r.sessionNew).join(',') : r.sessionNewError?.message,
    prompt: r.prompt ? r.prompt.stopReason : r.promptError?.message?.slice(0, 160),
    exitsOnStdinEof: r.exitsOnStdinEof,
    ...(authMethod ? { authenticate: r.authenticate ?? r.authenticateError, elicitations: r.elicitations } : {}),
  };
  console.log(JSON.stringify(summary[id]));
}
await e.remove(c.Id);
await e.removeVolume(HOME);
stopService();
