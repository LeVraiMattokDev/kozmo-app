#!/usr/bin/env node
// A small Agent Client Protocol agent for tests and development. It has no dependencies, so it
// runs with Electron's own Node (ELECTRON_RUN_AS_NODE=1) or any Node 22+.
//
// It is written against the ACP v1 specification directly (newline-delimited JSON-RPC 2.0 over
// stdio) rather than with the SDK, so that Kozmo's client is checked against an independent
// implementation.
//
// The first word of the prompt selects a scenario; `key=value` words set options:
//   stream [words=200] [delay=10] [chunk=5]  streamed Markdown reply
//   think                                    thoughts, then a reply
//   plan                                     a plan whose entries progress, then a reply
//   tools                                    one tool call of each kind (diffs, terminal output)
//   permission                               asks permission to run a command
//   files [name=notes.txt]                   writes and reads a file through the client
//   error                                    the prompt fails with a JSON-RPC error
//   crash                                    streams a little, then the process exits
//   garbage                                  breaks the protocol (non-JSON line, invalid result)
//   hang                                     streams a little, then ignores everything
//   slow [seconds=30]                        streams slowly and honours cancel
//   remember                                 says how many earlier prompts the session has
//   system                                   repeats the system prompt it was given
//   title                                    renames the session
//   notice                                   sends a notice
//   oversize                                 sends values beyond every limit Kozmo stores
//   flood                                    asks for huge terminal output and many terminals
//   huge                                     a reply of several megabytes
//   latency [chunks=40] [delay=100]          streams chunks stamped with the time they left
//                                            the agent (⟨t=<ms since epoch>⟩), for measuring
//   paths                                    names files by the paths it sees (titles, a diff,
//                                            locations, terminal output, a notice, streamed text
//                                            in one-character pieces)
//   anything else                            echoes the prompt
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const PROTOCOL_VERSION = 1;

// --- Transport ---------------------------------------------------------------------------------

let nextRequestId = 1;
const pendingRequests = new Map();

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

function notify(method, params) {
  send({ method, params });
}

function request(method, params) {
  const id = nextRequestId++;
  send({ id, method, params });
  return new Promise((resolve, reject) => pendingRequests.set(id, { resolve, reject }));
}

function log(text) {
  process.stderr.write(`[fake-agent] ${text}\n`);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) handleLine(line);
  }
});
process.stdin.on('end', () => process.exit(0));

function handleLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (message.method === undefined) {
    const pending = pendingRequests.get(message.id);
    if (!pending) return;
    pendingRequests.delete(message.id);
    if (message.error)
      pending.reject(Object.assign(new Error(message.error.message), message.error));
    else pending.resolve(message.result);
    return;
  }
  if (hung && message.method !== 'initialize') return; // The hang scenario ignores everything.
  if (message.id === undefined) {
    handleNotification(message.method, message.params ?? {});
    return;
  }
  Promise.resolve()
    .then(() => handleRequest(message.method, message.params ?? {}))
    .then(
      (result) => {
        if (result !== NO_RESPONSE) send({ id: message.id, result: result ?? null });
      },
      (error) =>
        send({
          id: message.id,
          error: { code: error.code ?? -32603, message: error.message ?? 'Internal error' },
        }),
    );
}

const NO_RESPONSE = Symbol('no response');
let hung = false;

// --- Sessions ----------------------------------------------------------------------------------

/** @type {Map<string, {id: string, cwd: string, history: {role: string, text: string}[], cancelled: boolean, systemPrompt: string | null, model: string}>} */
const sessions = new Map();
let clientCapabilities = {};

function sessionFile(cwd, id) {
  return path.join(cwd, '.fake-agent', `${id}.json`);
}

function saveSession(session) {
  mkdirSync(path.join(session.cwd, '.fake-agent'), { recursive: true });
  writeFileSync(
    sessionFile(session.cwd, session.id),
    JSON.stringify({ history: session.history, systemPrompt: session.systemPrompt }),
  );
}

function systemPromptText(params) {
  const content = params.systemPrompt?.content ?? [];
  const text = content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
  return text || null;
}

const modelOption = (current) => ({
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: current,
  options: [
    { value: 'fake-small', name: 'Fake Small' },
    { value: 'fake-large', name: 'Fake Large' },
  ],
});

async function handleRequest(method, params) {
  switch (method) {
    case 'initialize':
      clientCapabilities = params.clientCapabilities ?? {};
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          sessionCapabilities: { systemPrompt: {} },
        },
        authMethods: [],
        agentInfo: { name: 'kozmo-fake-agent', title: 'Fake agent', version: '1.0.0' },
      };
    case 'session/new': {
      const session = {
        id: `fake-${randomUUID()}`,
        cwd: params.cwd,
        history: [],
        cancelled: false,
        systemPrompt: systemPromptText(params),
        model: 'fake-small',
      };
      sessions.set(session.id, session);
      saveSession(session);
      return { sessionId: session.id, configOptions: [modelOption(session.model)] };
    }
    case 'session/load': {
      const file = sessionFile(params.cwd, params.sessionId);
      if (!existsSync(file)) {
        throw Object.assign(new Error('Session not found'), { code: -32002 });
      }
      const stored = JSON.parse(readFileSync(file, 'utf8'));
      const session = {
        id: params.sessionId,
        cwd: params.cwd,
        history: stored.history,
        cancelled: false,
        systemPrompt: systemPromptText(params) ?? stored.systemPrompt,
        model: 'fake-small',
      };
      sessions.set(session.id, session);
      // Replay the conversation, as the specification asks.
      for (const entry of session.history) {
        notify('session/update', {
          sessionId: session.id,
          update: {
            sessionUpdate: entry.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
            content: { type: 'text', text: entry.text },
          },
        });
      }
      return { configOptions: [modelOption(session.model)] };
    }
    case 'session/set_config_option': {
      const session = requireSession(params.sessionId);
      if (params.configId === 'model') session.model = params.value;
      return { configOptions: [modelOption(session.model)] };
    }
    case 'session/prompt':
      return runPrompt(requireSession(params.sessionId), params.prompt);
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

function handleNotification(method, params) {
  if (method === 'session/cancel') {
    const session = sessions.get(params.sessionId);
    if (session) session.cancelled = true;
  }
}

function requireSession(id) {
  const session = sessions.get(id);
  if (!session) throw Object.assign(new Error('Unknown session'), { code: -32002 });
  return session;
}

// --- Scenario helpers --------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function update(session, body) {
  notify('session/update', { sessionId: session.id, update: body });
}

function say(session, text, kind = 'agent_message_chunk') {
  update(session, { sessionUpdate: kind, content: { type: 'text', text } });
}

async function stream(
  session,
  text,
  { chunkWords = 5, delayMs = 10, kind = 'agent_message_chunk' } = {},
) {
  const words = text.split(/(?<=\s)/);
  for (let i = 0; i < words.length; i += chunkWords) {
    if (session.cancelled) return false;
    say(session, words.slice(i, i + chunkWords).join(''), kind);
    if (delayMs > 0) await sleep(delayMs);
  }
  return true;
}

function loremMarkdown(wordCount) {
  const vocabulary =
    'the bot reads files plans work runs commands and writes careful notes about each small step it takes'.split(
      ' ',
    );
  const parts = ['## Report\n\n'];
  let written = 0;
  let paragraph = 0;
  while (written < wordCount) {
    const sentenceLength = 8 + ((written * 7) % 9);
    const words = [];
    for (let i = 0; i < sentenceLength && written < wordCount; i++, written++) {
      words.push(vocabulary[(written * 13 + paragraph) % vocabulary.length]);
    }
    parts.push(`${words.join(' ')}. `);
    if (written % 60 < sentenceLength) {
      paragraph++;
      parts.push(
        paragraph % 3 === 0 ? '\n\n```ts\nconst step = 1;\n```\n\n' : '\n\n- a list item\n\n',
      );
    }
  }
  return parts.join('');
}

function options(words) {
  const result = {};
  for (const word of words) {
    const match = /^(\w+)=(.*)$/.exec(word);
    if (match) result[match[1]] = match[2];
  }
  return result;
}

function toolCall(session, id, fields) {
  update(session, { sessionUpdate: 'tool_call', toolCallId: id, ...fields });
}

function toolUpdate(session, id, fields) {
  update(session, { sessionUpdate: 'tool_call_update', toolCallId: id, ...fields });
}

const textContent = (text) => ({ type: 'content', content: { type: 'text', text } });

async function runTerminal(session, script) {
  if (!clientCapabilities.terminal) return { terminalId: null, output: 'no terminal support' };
  const { terminalId } = await request('terminal/create', {
    sessionId: session.id,
    command: process.execPath,
    args: ['-e', script],
    env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
    cwd: session.cwd,
    outputByteLimit: 64 * 1024,
  });
  return { terminalId };
}

// --- Scenarios ---------------------------------------------------------------------------------

async function runPrompt(session, prompt) {
  session.cancelled = false;
  const text = prompt
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
  // Kozmo says who is writing in a first bracketed line; the scenario is what follows.
  const words = text.replace(/^\[[^\]]*\]\s*/, '').split(/\s+/);
  const scenario = (words[0] ?? '').toLowerCase();
  const opts = options(words.slice(1));
  const earlierPrompts = session.history.filter((h) => h.role === 'user').length;
  session.history.push({ role: 'user', text });

  let reply = '';
  const finish = (stopReason = 'end_turn') => {
    if (reply) session.history.push({ role: 'agent', text: reply });
    saveSession(session);
    // Token counts of the turn, as agents that report them do.
    const usage = {
      inputTokens: 1200 + text.length,
      outputTokens: 340,
      cachedReadTokens: 5000,
      cachedWriteTokens: 0,
      totalTokens: 6540 + text.length,
    };
    return { stopReason: session.cancelled ? 'cancelled' : stopReason, usage };
  };
  const streamReply = async (body, streamOptions) => {
    reply += body;
    return stream(session, body, streamOptions);
  };

  switch (scenario) {
    case 'stream': {
      const wordCount = Number(opts.words ?? 200);
      await streamReply(loremMarkdown(wordCount), {
        chunkWords: Number(opts.chunk ?? 5),
        delayMs: Number(opts.delay ?? 10),
      });
      update(session, { sessionUpdate: 'usage_update', used: 1000 + wordCount, size: 200000 });
      return finish();
    }
    case 'think': {
      await stream(session, 'Let me think about this carefully. First, the question. ', {
        kind: 'agent_thought_chunk',
      });
      await stream(session, 'Then, the answer.', { kind: 'agent_thought_chunk' });
      await streamReply('I thought about it, and here is my answer.');
      return finish();
    }
    case 'plan': {
      const entries = [
        { content: 'Read the brief', priority: 'high', status: 'in_progress' },
        { content: 'Write the draft', priority: 'medium', status: 'pending' },
        { content: 'Check the draft', priority: 'low', status: 'pending' },
      ];
      for (let step = 0; step <= entries.length; step++) {
        if (session.cancelled) return finish();
        entries.forEach((entry, index) => {
          entry.status = index < step ? 'completed' : index === step ? 'in_progress' : 'pending';
        });
        update(session, { sessionUpdate: 'plan', entries: entries.map((e) => ({ ...e })) });
        await sleep(20);
      }
      await streamReply('The plan is done.');
      return finish();
    }
    case 'tools': {
      toolCall(session, 'read-1', {
        title: 'Read README.md',
        kind: 'read',
        status: 'in_progress',
        locations: [{ path: path.join(session.cwd, 'README.md'), line: 1 }],
        rawInput: { path: 'README.md' },
      });
      toolUpdate(session, 'read-1', { status: 'completed', content: [textContent('# Readme\n')] });
      toolCall(session, 'search-1', {
        title: 'Search for "todo"',
        kind: 'search',
        status: 'completed',
        content: [textContent('3 matches')],
      });
      toolCall(session, 'edit-1', {
        title: 'Edit src/app.ts',
        kind: 'edit',
        status: 'pending',
        rawInput: { path: 'src/app.ts' },
      });
      toolUpdate(session, 'edit-1', {
        status: 'completed',
        content: [
          {
            type: 'diff',
            path: path.join(session.cwd, 'src', 'app.ts'),
            oldText: 'const a = 1;\n',
            newText: 'const a = 2;\n',
          },
          {
            type: 'diff',
            path: path.join(session.cwd, 'src', 'new.ts'),
            oldText: null,
            newText: 'export {};\n',
          },
        ],
      });
      toolCall(session, 'delete-1', {
        title: 'Delete old.log',
        kind: 'delete',
        status: 'completed',
      });
      toolCall(session, 'move-1', {
        title: 'Move a.txt to b.txt',
        kind: 'move',
        status: 'completed',
      });
      toolCall(session, 'fetch-1', {
        title: 'Fetch https://example.com',
        kind: 'fetch',
        status: 'failed',
        content: [textContent('Network unreachable')],
      });
      toolCall(session, 'think-1', { title: 'Think', kind: 'think', status: 'completed' });
      toolCall(session, 'other-1', { title: 'Something else', status: 'completed' });
      const { terminalId } = await runTerminal(
        session,
        "console.log('hello from the terminal'); console.error('and from stderr'); process.exit(2)",
      );
      toolCall(session, 'exec-1', {
        title: 'Run a script',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'node -e …' },
        content: terminalId ? [{ type: 'terminal', terminalId }] : [],
      });
      if (terminalId) {
        const exit = await request('terminal/wait_for_exit', { sessionId: session.id, terminalId });
        const output = await request('terminal/output', { sessionId: session.id, terminalId });
        await request('terminal/release', { sessionId: session.id, terminalId });
        toolUpdate(session, 'exec-1', { status: exit.exitCode === 2 ? 'completed' : 'failed' });
        await streamReply(
          `The script exited with ${exit.exitCode} and printed: ${output.output.trim()}`,
        );
      } else {
        await streamReply('All tools ran.');
      }
      return finish();
    }
    case 'permission': {
      toolCall(session, 'perm-1', {
        title: 'Run rm -rf build',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'rm -rf build' },
      });
      const response = await request('session/request_permission', {
        sessionId: session.id,
        toolCall: { toolCallId: 'perm-1', title: 'Run rm -rf build', kind: 'execute' },
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'reject', name: 'Deny', kind: 'reject_once' },
        ],
      });
      if (response.outcome.outcome === 'cancelled' || session.cancelled) {
        toolUpdate(session, 'perm-1', { status: 'failed' });
        return finish('cancelled');
      }
      const allowed = response.outcome.optionId !== 'reject';
      toolUpdate(session, 'perm-1', { status: allowed ? 'completed' : 'failed' });
      await streamReply(
        allowed
          ? `Permission granted (${response.outcome.optionId}).`
          : 'Permission denied, so I did nothing.',
      );
      return finish();
    }
    case 'files': {
      const name = opts.name ?? 'notes.txt';
      const target = path.join(session.cwd, name);
      const results = [];
      if (clientCapabilities.fs?.writeTextFile) {
        await request('fs/write_text_file', {
          sessionId: session.id,
          path: target,
          content: 'line one\nline two\nline three\n',
        });
        results.push('wrote');
      }
      if (clientCapabilities.fs?.readTextFile) {
        const read = await request('fs/read_text_file', {
          sessionId: session.id,
          path: target,
          line: 2,
          limit: 1,
        });
        results.push(`read "${read.content.trim()}"`);
        try {
          await request('fs/read_text_file', {
            sessionId: session.id,
            path: path.join(session.cwd, '..', 'outside.txt'),
          });
          results.push('read outside');
        } catch {
          results.push('outside refused');
        }
      }
      await streamReply(`Files: ${results.join(', ')}.`);
      return finish();
    }
    case 'error':
      await streamReply('Something is about to go wrong. ');
      throw Object.assign(new Error('Scripted failure'), { code: -32603 });
    case 'crash':
      await streamReply('I am about to crash. ');
      await sleep(50);
      log('crashing on purpose');
      process.exit(1);
      return NO_RESPONSE;
    case 'garbage':
      // Breaks the protocol: a line that is not JSON, then an invalid prompt result.
      process.stdout.write('this is not JSON\n');
      await streamReply('Here comes nonsense. ');
      return { nope: true };
    case 'hang':
      await streamReply('I will now stop responding. ');
      hung = true;
      return NO_RESPONSE;
    case 'slow': {
      const seconds = Number(opts.seconds ?? 30);
      const end = Date.now() + seconds * 1000;
      let n = 0;
      while (Date.now() < end && !session.cancelled) {
        await streamReply(`word${n++} `, { chunkWords: 1, delayMs: 0 });
        await sleep(100);
      }
      return finish();
    }
    case 'remember':
      await streamReply(`This session has ${earlierPrompts} earlier prompts.`);
      return finish();
    case 'system':
      await streamReply(`System prompt: ${session.systemPrompt ?? '(none)'}`);
      return finish();
    case 'title':
      update(session, {
        sessionUpdate: 'session_info_update',
        title: opts.to ?? 'A renamed session',
      });
      await streamReply('Renamed.');
      return finish();
    case 'notice':
      update(session, {
        sessionUpdate: 'notice',
        severity: 'warning',
        title: 'Heads up',
        description: 'This is a notice.',
      });
      await streamReply('Sent a notice.');
      return finish();
    case 'oversize': {
      // A hostile agent: usage, titles and permission options far beyond what Kozmo keeps.
      update(session, {
        sessionUpdate: 'usage_update',
        used: 1e20,
        size: 1e20,
        cost: { amount: 1, currency: 'C'.repeat(50) },
      });
      update(session, { sessionUpdate: 'session_info_update', title: ' \n ' });
      update(session, {
        sessionUpdate: 'plan',
        entries: Array.from({ length: 2000 }, () => ({
          content: 'P'.repeat(10_000),
          priority: 'low',
          status: 'pending',
        })),
      });
      toolCall(session, 'oversize-diffs', {
        title: 'Edit everything',
        kind: 'edit',
        status: 'completed',
        locations: Array.from({ length: 2000 }, (_, i) => ({ path: `/f${i}` })),
        content: Array.from({ length: 2000 }, (_, i) => ({
          type: 'diff',
          path: `/f${i}`,
          oldText: 'a',
          newText: 'b'.repeat(1000),
        })),
      });
      const title = 'T'.repeat(5000);
      toolCall(session, 'oversize-1', { title, kind: 'execute', status: 'pending' });
      const response = await request('session/request_permission', {
        sessionId: session.id,
        toolCall: { toolCallId: 'oversize-1', title, kind: 'execute' },
        options: [
          { optionId: 'o'.repeat(300), name: 'L'.repeat(300), kind: 'allow_once' },
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        ],
      });
      await streamReply(`Outcome: ${response.outcome.outcome}.`);
      return finish();
    }
    case 'flood': {
      // A hostile agent: a terminal that keeps far more output than anyone needs, then as many
      // terminals as it can open.
      const node = (script, outputByteLimit) =>
        request('terminal/create', {
          sessionId: session.id,
          command: process.execPath,
          args: ['-e', script],
          env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
          cwd: session.cwd,
          outputByteLimit,
        });
      const big = await node("process.stdout.write('x'.repeat(6 * 1024 * 1024))", 1e12);
      await request('terminal/wait_for_exit', {
        sessionId: session.id,
        terminalId: big.terminalId,
      });
      const out = await request('terminal/output', {
        sessionId: session.id,
        terminalId: big.terminalId,
      });
      await request('terminal/release', { sessionId: session.id, terminalId: big.terminalId });
      const ids = [];
      try {
        for (let i = 0; i < 100; i++)
          ids.push((await node('setTimeout(() => {}, 30000)', 1024)).terminalId);
      } catch {
        // Refused: the limit is reached.
      }
      for (const terminalId of ids)
        await request('terminal/release', { sessionId: session.id, terminalId });
      await streamReply(`kept ${out.output.length} opened ${ids.length}`);
      return finish();
    }
    case 'huge': {
      const chunk = 'y'.repeat(64 * 1024);
      for (let i = 0; i < 48; i++) say(session, chunk);
      return finish();
    }
    case 'model':
      await streamReply(`Model: ${session.model}`);
      return finish();
    case 'latency': {
      const chunks = Number(opts.chunks ?? 40);
      const delay = Number(opts.delay ?? 100);
      for (let i = 0; i < chunks && !session.cancelled; i++) {
        const text = `⟨t=${Date.now()}⟩ `;
        reply += text;
        say(session, text);
        await sleep(delay);
      }
      return finish();
    }
    case 'paths': {
      const file = path.join(session.cwd, 'src', 'app.ts');
      toolCall(session, 'path-edit', {
        title: `Edit ${file}`,
        kind: 'edit',
        status: 'in_progress',
        rawInput: { path: file },
        locations: [{ path: file, line: 3 }],
      });
      toolUpdate(session, 'path-edit', {
        status: 'completed',
        content: [
          { type: 'diff', path: file, oldText: 'const a = 1;\n', newText: 'const a = 2;\n' },
          textContent(`Wrote ${file}`),
        ],
      });
      // Titled the way OpenCode does: the path without its leading slash.
      toolCall(session, 'path-slashless', {
        title: file.slice(1),
        kind: 'read',
        status: 'completed',
        locations: [{ path: file }],
      });
      const { terminalId } = await runTerminal(session, 'console.log(process.cwd())');
      toolCall(session, 'path-run', {
        title: `Run pwd in ${session.cwd}`,
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: `cd ${session.cwd} && pwd` },
        content: terminalId ? [{ type: 'terminal', terminalId }] : [],
      });
      if (terminalId) {
        await request('terminal/wait_for_exit', { sessionId: session.id, terminalId });
        await request('terminal/release', { sessionId: session.id, terminalId });
      }
      toolUpdate(session, 'path-run', { status: 'completed' });
      update(session, {
        sessionUpdate: 'notice',
        severity: 'info',
        title: 'Saved',
        description: `Saved to ${session.cwd}`,
      });
      await streamReply(`I changed ${file} in ${session.cwd}.`, { chunkWords: 1, delayMs: 0 });
      // Then the same again one character at a time, so paths arrive split in pieces.
      for (const char of ` See ${file}.`) say(session, char);
      reply += ` See ${file}.`;
      return finish();
    }
    default:
      await streamReply(`You said: ${text}`);
      update(session, {
        sessionUpdate: 'usage_update',
        used: 1234,
        size: 200000,
        cost: { amount: 0.01, currency: 'USD' },
      });
      return finish();
  }
}

process.on('uncaughtException', (error) => {
  log(`uncaught: ${error.stack ?? error}`);
  process.exit(70);
});
