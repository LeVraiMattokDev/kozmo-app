#!/usr/bin/env node
// The `kozmo` command inside a bot's computer: how a bot talks to its team (other bots,
// routines). It hands its arguments to Kozmo through the bridge's local socket and prints the
// answer. All the logic lives in Kozmo itself.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

function socketPath() {
  if (process.env.KOZMO_SOCKET) return process.env.KOZMO_SOCKET;
  try {
    return fs.readFileSync(path.join(here, 'socket'), 'utf8').trim();
  } catch {
    return null;
  }
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (text += chunk));
    process.stdin.on('end', () => resolve(text));
    process.stdin.on('error', () => resolve(text));
  });
}

function request(target, body, attempt = 0) {
  return new Promise((resolve, reject) => {
    const client = net.connect(target);
    let answer = '';
    client.setEncoding('utf8');
    client.on('connect', () => client.write(`${JSON.stringify(body)}\n`));
    client.on('data', (chunk) => (answer += chunk));
    client.on('end', () => {
      try {
        resolve(JSON.parse(answer));
      } catch {
        reject(new Error('Kozmo did not answer.'));
      }
    });
    client.on('error', (error) => {
      // The bridge starts with the bot's agent: give it a moment.
      if (attempt < 20 && (error.code === 'ECONNREFUSED' || error.code === 'ENOENT')) {
        setTimeout(() => request(target, body, attempt + 1).then(resolve, reject), 300);
      } else reject(new Error('Kozmo is not reachable from this computer right now.'));
    });
  });
}

const argv = process.argv.slice(2);
const target = socketPath();
if (!target) {
  process.stderr.write('kozmo: this computer is not connected to Kozmo.\n');
  process.exit(1);
}
// A lone "-" means: the text comes from standard input.
const stdin = argv.includes('-') ? await readStdin() : '';
try {
  const result = await request(target, { argv, stdin });
  const text = typeof result.output === 'string' ? result.output : '';
  if (result.ok) {
    if (text) process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  } else {
    process.stderr.write(`kozmo: ${text || 'the request failed.'}\n`);
    process.exit(1);
  }
} catch (error) {
  process.stderr.write(`kozmo: ${error.message}\n`);
  process.exit(1);
}
