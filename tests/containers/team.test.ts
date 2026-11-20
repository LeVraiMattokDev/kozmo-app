import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestCore } from '../unit/main/harness';
import { closeCore, createContainerBot, createContainerCore, isPodman, sendAndWait } from './core';

describe(`the kozmo command in container computers (${isPodman() ? 'Podman' : 'Docker'})`, () => {
  let t: TestCore;
  let ada: { botId: string; computerId: string; conversationId: string };
  let linus: { botId: string; computerId: string; conversationId: string };

  beforeAll(async () => {
    t = createContainerCore();
    ada = await createContainerBot(t, { name: 'Ada', role: 'Researcher' });
    linus = await createContainerBot(t, { name: 'Linus', role: 'Developer' });
    // The command and its bridge arrive with the bot's agent.
    await sendAndWait(t, ada.conversationId, 'hello');
  });

  afterAll(async () => {
    await closeCore(t);
  });

  it('is on the path of the bot’s computer and knows who the bot is', async () => {
    const computer = t.core.liveComputer(ada.computerId);
    const who = await computer.exec({ command: '/bin/sh', args: ['-c', 'kozmo whoami'] });
    expect(who.stderr).toBe('');
    expect(who.stdout.trim()).toBe('Ada (Researcher) · this is you');
    const bots = await computer.exec({ command: 'kozmo', args: ['bots'] });
    expect(bots.stdout).toContain('- Linus (Developer)');
    // Only the bot's own account inside its computer reaches the bridge.
    const socket = await computer.exec({
      command: 'stat',
      args: ['-c', '%a %U', '/tmp/kozmo.sock'],
    });
    expect(socket.stdout.trim()).toBe('600 root');
  });

  it('carries a question to a bot in another computer and brings the answer back', async () => {
    const computer = t.core.liveComputer(ada.computerId);
    const asked = await computer.exec(
      { command: 'kozmo', args: ['ask', 'Linus', 'is', 'the', 'build', 'green?'] },
      { timeoutMs: 10 * 60_000 },
    );
    expect(asked.stderr).toBe('');
    expect(asked.stdout).toContain('Linus replied:');
    expect(asked.stdout).toContain('is the build green?');
    // A message of several lines goes through standard input.
    const long = await computer.exec(
      { command: 'kozmo', args: ['ask', 'Linus', '-'] },
      { stdin: 'first line\nsecond line\n', timeoutMs: 10 * 60_000 },
    );
    expect(long.stdout).toContain('second line');
    const conversations = await t.call('conversations.list', {
      botId: linus.botId,
      includeArchived: false,
    });
    expect(conversations.filter((c) => c.origin?.kind === 'bot')).toHaveLength(1);
  });

  it('lets the bot make itself a routine, and refuses what only the chief may do', async () => {
    const computer = t.core.liveComputer(ada.computerId);
    const made = await computer.exec({
      command: '/bin/sh',
      args: [
        '-c',
        'kozmo routine add --name "Morning news" --every weekdays --at 08:00 -- read the news and summarise it',
      ],
    });
    expect(made.stdout).toMatch(/Routine "Morning news" made: weekdays at 08:00/);
    expect(await t.call('routines.list', { botId: ada.botId })).toMatchObject([
      { name: 'Morning news', prompt: 'read the news and summarise it', createdByBotId: ada.botId },
    ]);
    const refused = await computer.exec({
      command: 'kozmo',
      args: ['bot', 'create', '--name', 'Grace'],
    });
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('Only the chief of the team adds bots.');
  });
});
