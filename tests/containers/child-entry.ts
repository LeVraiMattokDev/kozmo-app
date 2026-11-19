/**
 * Run as a separate process by agents.test.ts: starts a container bot with a long-running fake
 * agent turn and an extra long-lived process, prints what it started, then waits to be killed.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createContainerBot, createContainerCore } from './core';

async function main(): Promise<void> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'kozmo-child-'));
  const t = createContainerCore({ dataDir });
  const { computerId, conversationId } = await createContainerBot(t, { name: 'Child' });
  await t.call('computers.start', { computerId });
  await t.call('conversations.send', { conversationId, text: 'slow seconds=600' });
  await t.events.waitFor(
    () => t.events.of('turn.changed').some((e) => e.turn.state === 'running'),
    120_000,
    'turn running',
  );
  const extra = await t.core.liveComputer(computerId).spawn({ command: 'sleep', args: ['1001'] });
  extra.stdin.end();
  process.stdout.write(`${JSON.stringify({ computerId, dataDir })}\n`);
  await new Promise(() => undefined);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
