// Proves: an interactive sign-in command can be driven through an engine exec with a TTY
// (the same mechanism Kozmo's in-app terminal uses), including resize, and records what it
// prints. It never completes a sign-in: it only types the scripted keys and then kills the exec.
//
// Run:  node research/tty-run.mjs <engine> <container> '<json keys>' -- <cmd...>
//   engine: docker | podman | /path/to.sock
//   keys:   JSON array of [delayMs, "text"] pairs, e.g. '[[3000,"\r"],[2000,"\u001b[B"]]'
// Example:
//   node research/tty-run.mjs docker kozmo-research-explore '[]' -- opencode auth login
import { connect, stripAnsi } from './lib/engine.mjs';

const [engineName, container, keysJson, sep, ...cmd] = process.argv.slice(2);
if (sep !== '--' || !cmd.length) {
  console.error('usage: tty-run.mjs <engine> <container> <keysJson> -- <cmd...>');
  process.exit(2);
}
const keys = JSON.parse(keysJson || '[]');
const totalWait = Number(process.env.WAIT_MS || 6000);
const e = await connect(engineName);
const { execId, socket } = await e.execStream(container, cmd, {
  tty: true,
  env: ['TERM=xterm-256color', 'COLUMNS=120', 'LINES=40', ...(process.env.EXEC_ENV ? process.env.EXEC_ENV.split(' ') : [])],
});
// Resize right away: TUIs read the size from the PTY.
await e.execResize(execId, 120, 40);
let raw = '';
socket.on('data', (c) => {
  raw += c.toString('utf8');
});
let snapshot = 0;
const show = (label) => {
  const text = stripAnsi(raw.slice(snapshot));
  snapshot = raw.length;
  const lines = text.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l, i, a) => l || (a[i - 1] ?? ''));
  console.log(`----- ${label} -----\n${lines.join('\n')}`);
};
await new Promise((r) => setTimeout(r, Number(process.env.FIRST_WAIT_MS || 4000)));
show('initial screen');
for (const [delay, text] of keys) {
  socket.write(text);
  await new Promise((r) => setTimeout(r, delay));
  show(`after ${JSON.stringify(text)}`);
}
await new Promise((r) => setTimeout(r, totalWait - 4000 > 0 ? 0 : 0));
// Ctrl-C twice, then drop the connection.
socket.write('\x03');
await new Promise((r) => setTimeout(r, 300));
socket.write('\x03');
socket.destroy();
const info = await e.execInspect(execId);
console.log(`----- exec running after disconnect: ${info.Running} pid=${info.Pid}`);
process.exit(0);
