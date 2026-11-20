#!/usr/bin/env node
// Runs inside a bot's computer, started by Kozmo. It listens on a local socket for the `kozmo`
// command and relays each request to Kozmo over its own standard output, and Kozmo's answer
// back over its standard input: one JSON object per line, in both directions. No network port
// is opened and nothing outside the computer can reach the socket.
import fs from 'node:fs';
import net from 'node:net';
import readline from 'node:readline';

const socketPath = process.argv[2];
if (!socketPath) process.exit(2);

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const waiting = new Map();
let nextId = 1;

if (!socketPath.startsWith('\\\\')) {
  try {
    fs.unlinkSync(socketPath);
  } catch {
    // No socket left from an earlier run.
  }
}

const server = net.createServer((client) => {
  let buffer = '';
  let asked = false;
  client.setEncoding('utf8');
  client.on('data', (chunk) => {
    if (asked) return;
    buffer += chunk;
    if (buffer.length > 4_000_000) {
      client.destroy();
      return;
    }
    const end = buffer.indexOf('\n');
    if (end === -1) return;
    asked = true;
    let body;
    try {
      body = JSON.parse(buffer.slice(0, end));
    } catch {
      client.end(`${JSON.stringify({ ok: false, output: 'Malformed request.' })}\n`);
      return;
    }
    const id = nextId++;
    waiting.set(id, client);
    send({ t: 'req', id, body });
  });
  client.on('error', () => undefined);
  client.on('close', () => {
    for (const [id, other] of waiting) {
      if (other !== client) continue;
      waiting.delete(id);
      send({ t: 'gone', id });
    }
  });
});

server.on('error', (error) => {
  send({ t: 'error', message: String(error && error.message) });
  process.exit(1);
});
server.listen(socketPath, () => {
  try {
    fs.chmodSync(socketPath, 0o600);
  } catch {
    // Named pipes (Windows) have no mode.
  }
  send({ t: 'ready' });
});

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.t !== 'res') return;
  const client = waiting.get(message.id);
  waiting.delete(message.id);
  if (client) client.end(`${JSON.stringify(message.body)}\n`);
});
// Kozmo went away: so does the bridge.
process.stdin.on('end', () => process.exit(0));
