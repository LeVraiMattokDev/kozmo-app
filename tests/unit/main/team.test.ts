import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { describeSchedule, nextRun, parseSchedule } from '../../../src/main/team/schedule';
import { parseArgs } from '../../../src/main/team/service';
import { createFakeBot, createTestCore, removeDir, type TestCore } from './harness';

const cores: TestCore[] = [];
function setup(options: Parameters<typeof createTestCore>[0] = {}): TestCore {
  const t = createTestCore(options);
  cores.push(t);
  return t;
}
afterEach(async () => {
  for (const t of cores.splice(0)) {
    await t.close();
    removeDir(t.dataDir);
  }
});

async function turnEnded(t: TestCore, turnId: string): Promise<void> {
  await t.events.waitFor(
    () =>
      t.events
        .of('turn.changed')
        .some(
          (e) =>
            e.turn.id === turnId && ['completed', 'cancelled', 'failed'].includes(e.turn.state),
        ),
    15_000,
    `turn ${turnId} to end`,
  );
}

async function say(t: TestCore, conversationId: string, text: string): Promise<void> {
  const { turn } = await t.call('conversations.send', { conversationId, text });
  await turnEnded(t, turn.id);
}

const at = (y: number, m: number, d: number, h: number, min = 0): number =>
  new Date(y, m - 1, d, h, min).getTime();

describe('routine schedules', () => {
  it('finds the next run of an interval and of a time of day', () => {
    const now = at(2026, 11, 20, 10, 30); // a Friday
    expect(nextRun({ kind: 'interval', minutes: 30 }, now)).toBe(now + 30 * 60_000);
    expect(nextRun({ kind: 'daily', time: '09:00', days: [] }, now)).toBe(at(2026, 11, 21, 9));
    expect(nextRun({ kind: 'daily', time: '18:00', days: [] }, now)).toBe(at(2026, 11, 20, 18));
    // Weekdays: after Friday's run comes Monday's.
    expect(nextRun({ kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] }, now)).toBe(
      at(2026, 11, 23, 9),
    );
    // Exactly at the time: the run after this one.
    expect(nextRun({ kind: 'daily', time: '10:30', days: [] }, now)).toBe(at(2026, 11, 21, 10, 30));
  });

  it('reads the words of the command', () => {
    const now = at(2026, 11, 20, 10); // a Friday
    expect(parseSchedule({ every: '30 minutes' }, now)).toEqual({ kind: 'interval', minutes: 30 });
    expect(parseSchedule({ every: '2 hours' }, now)).toEqual({ kind: 'interval', minutes: 120 });
    expect(parseSchedule({ every: 'hourly' }, now)).toEqual({ kind: 'interval', minutes: 60 });
    expect(parseSchedule({ every: 'daily', at: '9:15' }, now)).toEqual({
      kind: 'daily',
      time: '09:15',
      days: [],
    });
    expect(parseSchedule({ every: 'weekdays', at: '6pm' }, now)).toEqual({
      kind: 'daily',
      time: '18:00',
      days: [1, 2, 3, 4, 5],
    });
    expect(parseSchedule({ every: 'weekly', on: 'mon' }, now)).toEqual({
      kind: 'daily',
      time: '09:00',
      days: [1],
    });
    expect(parseSchedule({ every: 'weekly' }, now)).toMatchObject({ days: [5] });
    expect(parseSchedule({ at: '07:00', on: 'tuesday, thursday' }, now)).toEqual({
      kind: 'daily',
      time: '07:00',
      days: [2, 4],
    });
    // What cannot be understood is said, never guessed.
    expect(parseSchedule({}, now)).toMatch(/Say when/);
    expect(parseSchedule({ every: '1 minute' }, now)).toMatch(/every 5 minutes/);
    expect(parseSchedule({ every: 'daily', at: '25:00' }, now)).toMatch(/not a time/);
    expect(parseSchedule({ every: 'sometimes' }, now)).toMatch(/not a schedule/);
  });

  it('says a schedule in words', () => {
    expect(describeSchedule({ kind: 'interval', minutes: 30 })).toBe('Every 30 minutes');
    expect(describeSchedule({ kind: 'interval', minutes: 60 })).toBe('Every hour');
    expect(describeSchedule({ kind: 'daily', time: '09:00', days: [] })).toBe('Every day at 09:00');
    expect(describeSchedule({ kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] })).toBe(
      'Weekdays at 09:00',
    );
    expect(describeSchedule({ kind: 'daily', time: '18:30', days: [1, 3, 5] })).toBe(
      'Mon, Wed and Fri at 18:30',
    );
  });

  it('splits flags from words and from the text after "--"', () => {
    const parsed = parseArgs([
      'routine',
      'add',
      '--name',
      'Daily news',
      '--every=daily',
      '--',
      'read',
      'the',
      'news',
    ]);
    expect(parsed.words).toEqual(['routine', 'add']);
    expect(Object.fromEntries(parsed.flags)).toEqual({ name: 'Daily news', every: 'daily' });
    expect(parsed.rest).toBe('read the news');
    expect(parseArgs(['routines', '--all']).flags.get('all')).toBe('');
  });
});

describe('the team', () => {
  it('lets a bot run the kozmo command in its own computer', async () => {
    const t = setup();
    const ada = await createFakeBot(t, { name: 'Ada', role: 'Researcher' });
    await createFakeBot(t, { name: 'Linus', role: 'Developer' });
    // The command and its bridge arrive with the bot's agent.
    await say(t, ada.conversationId, 'hello');
    const computer = t.core.liveComputer(ada.computerId);
    const command = path.join(computer.toAgentPath('/.kozmo/bin'), 'kozmo');
    const who = await computer.exec({ command, args: ['whoami'] });
    expect(who.stderr).toBe('');
    expect(who.stdout.trim()).toBe('Ada (Researcher) · this is you');
    const bots = await computer.exec({ command, args: ['bots'] });
    expect(bots.stdout).toContain('- Linus (Developer)');
    const unknown = await computer.exec({ command, args: ['dance'] });
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain('"dance" is not a kozmo command');
    // The brief tells the bot about the command and its teammates.
    await say(t, ada.conversationId, 'system');
    const { items } = await t.call('conversations.items', {
      conversationId: ada.conversationId,
      beforeSeq: null,
      limit: 100,
    });
    const said = items.flatMap((i) => (i.type === 'bot-message' ? [i.text] : [])).join('\n');
    expect(said).toContain('kozmo ask');
    expect(said).toContain('Linus (Developer)');
  });

  it('carries a question from one bot to another and brings the answer back', async () => {
    const t = setup();
    const ada = await createFakeBot(t, { name: 'Ada' });
    const linus = await createFakeBot(t, { name: 'Linus' });
    const team = t.core.team();
    const answer = await team.command(
      ada.botId,
      ['ask', 'linus', 'is', 'the', 'build', 'green?'],
      '',
    );
    expect(answer.ok).toBe(true);
    expect(answer.output).toContain('Linus replied:');
    expect(answer.output).toContain('is the build green?');
    // The person can read the exchange: a conversation of Linus with Ada, each message signed.
    const conversations = await t.call('conversations.list', {
      botId: linus.botId,
      includeArchived: false,
    });
    const withAda = conversations.find((c) => c.origin?.kind === 'bot');
    expect(withAda).toMatchObject({ title: 'With Ada', origin: { kind: 'bot', botId: ada.botId } });
    const { items } = await t.call('conversations.items', {
      conversationId: withAda?.id ?? '',
      beforeSeq: null,
      limit: 100,
    });
    expect(items[0]).toMatchObject({
      type: 'user-message',
      text: 'is the build green?',
      author: { kind: 'bot', botId: ada.botId, name: 'Ada' },
    });
    // A second message uses the same conversation.
    await team.command(ada.botId, ['ask', 'Linus', '-'], 'and the tests?\n');
    expect(
      (await t.call('conversations.list', { botId: linus.botId, includeArchived: false })).filter(
        (c) => c.origin?.kind === 'bot',
      ),
    ).toHaveLength(1);
    // Mistakes are answered in words.
    expect((await team.command(ada.botId, ['ask', 'ada', 'hi'], '')).output).toMatch(/That is you/);
    expect((await team.command(ada.botId, ['ask', 'nobody', 'hi'], '')).output).toMatch(
      /no bot called "nobody"/,
    );
    expect((await team.command(ada.botId, ['ask', 'linus'], '')).output).toMatch(/empty/);
  });

  it('refuses to ask back a bot that is waiting for the answer', async () => {
    const t = setup();
    const ada = await createFakeBot(t, { name: 'Ada' });
    const linus = await createFakeBot(t, { name: 'Linus' });
    const team = t.core.team();
    const pending = team.command(ada.botId, ['ask', 'Linus', 'slow', 'seconds=3'], '');
    await t.events.waitFor(
      () => t.events.of('turn.changed').some((e) => e.turn.state === 'running'),
      10_000,
      'Linus to start answering',
    );
    const back = await team.command(linus.botId, ['ask', 'Ada', 'what do you mean?'], '');
    expect(back.ok).toBe(false);
    expect(back.output).toMatch(/Ada is waiting for your answer/);
    // Writing without waiting is not a loop.
    expect((await pending).ok).toBe(true);
    expect((await team.command(linus.botId, ['ask', 'Ada', 'thanks'], '')).ok).toBe(true);
  });

  it('gives a bot routines it makes itself, runs them and records how they went', async () => {
    const t = setup();
    const ada = await createFakeBot(t, { name: 'Ada' });
    const team = t.core.team();
    const made = await team.command(
      ada.botId,
      [
        'routine',
        'add',
        '--name',
        'Morning news',
        '--every',
        'daily',
        '--at',
        '08:30',
        '--',
        'read',
        'the',
        'news',
      ],
      '',
    );
    expect(made.output).toMatch(/Routine "Morning news" made: every day at 08:30/);
    const [routine] = await t.call('routines.list', { botId: ada.botId });
    expect(routine).toMatchObject({
      name: 'Morning news',
      prompt: 'read the news',
      schedule: { kind: 'daily', time: '08:30', days: [] },
      enabled: true,
      createdByBotId: ada.botId,
      lastStatus: null,
    });
    expect(routine?.nextRunAt).toBeGreaterThan(Date.now());
    expect((await team.command(ada.botId, ['routines'], '')).output).toContain('Morning news');

    const started = await t.call('routines.run', { routineId: routine?.id ?? '' });
    expect(started.lastStatus).toBe('running');
    await t.events.waitFor(
      () => t.events.of('routine.changed').some((e) => e.routine.lastStatus === 'completed'),
      15_000,
      'the routine to finish',
    );
    const conversation = await t.call('conversations.get', {
      conversationId: started.conversationId ?? '',
    });
    expect(conversation).toMatchObject({
      title: 'Morning news',
      origin: { kind: 'routine', routineId: started.id },
    });
    const { items } = await t.call('conversations.items', {
      conversationId: conversation.id,
      beforeSeq: null,
      limit: 100,
    });
    expect(items[0]).toMatchObject({
      type: 'user-message',
      text: 'read the news',
      author: { kind: 'routine', name: 'Morning news' },
    });

    // Pausing stops the clock; resuming counts from now.
    const id = (routine?.id ?? '').slice(0, 8);
    expect((await team.command(ada.botId, ['routine', 'pause', id], '')).ok).toBe(true);
    expect((await t.call('routines.list', { botId: ada.botId }))[0]).toMatchObject({
      enabled: false,
      nextRunAt: null,
    });
    await team.command(ada.botId, ['routine', 'resume', id], '');
    expect((await t.call('routines.list', { botId: ada.botId }))[0]?.nextRunAt).not.toBeNull();
    expect((await team.command(ada.botId, ['routine', 'remove', id], '')).ok).toBe(true);
    expect(await t.call('routines.list', { botId: ada.botId })).toEqual([]);
    expect(t.events.of('routine.removed')).toHaveLength(1);
  });

  it('runs a routine by the clock and plans its next run', async () => {
    const t = setup();
    const ada = await createFakeBot(t, { name: 'Ada' });
    const before = Date.now();
    const routine = await t.call('routines.create', {
      botId: ada.botId,
      name: 'Check',
      prompt: 'check the queue',
      schedule: { kind: 'interval', minutes: 5 },
      enabled: true,
    });
    expect(routine.nextRunAt).toBeGreaterThanOrEqual(before + 5 * 60_000);
    // What the clock does when the time has come.
    const due = t.core.team().runRoutine(routine.id, 'clock');
    expect(due.lastStatus).toBe('running');
    expect(due.lastRunAt).toBeGreaterThanOrEqual(before);
    expect(due.nextRunAt).toBeGreaterThanOrEqual((due.lastRunAt ?? 0) + 5 * 60_000);
    await t.events.waitFor(
      () => t.events.of('routine.changed').some((e) => e.routine.lastStatus === 'completed'),
      15_000,
      'the routine to finish',
    );
    // A run that finds the bot still busy with the last one is put off, not piled up.
    const busy = t.core.team().runRoutine(routine.id, 'clock');
    expect(busy.lastStatus).toBe('running');
    const again = t.core.team().runRoutine(routine.id, 'clock');
    expect(again.nextRunAt).toBeLessThan(Date.now() + 2 * 60_000);
    await t.events.waitFor(
      () =>
        t.events.of('routine.changed').filter((e) => e.routine.lastStatus === 'completed').length >=
        2,
      15_000,
      'the second run to finish',
    );
  });

  it('lets only the chief add bots and manage the others’ routines', async () => {
    const t = setup();
    const ada = await createFakeBot(t, { name: 'Ada' });
    const linus = await createFakeBot(t, { name: 'Linus' });
    const team = t.core.team();
    const refused = await team.command(ada.botId, ['bot', 'create', '--name', 'Grace'], '');
    expect(refused).toEqual({ ok: false, output: 'Only the chief of the team adds bots.' });
    expect(
      (
        await team.command(
          ada.botId,
          ['routine', 'add', '--bot', 'Linus', '--name', 'x', '--every', 'hourly', '--', 'go'],
          '',
        )
      ).output,
    ).toMatch(/Only the chief/);

    const settings = await t.call('bots.setChief', { botId: ada.botId });
    expect(settings.chiefBotId).toBe(ada.botId);
    expect((await team.command(ada.botId, ['whoami'], '')).output).toContain('chief of the team');
    const created = await team.command(
      ada.botId,
      ['bot', 'create', '--name', 'Grace', '--role', 'Writer', '--', 'Write', 'release', 'notes.'],
      '',
    );
    expect(created.output).toMatch(/Grace joined the team as Writer/);
    const bots = await t.call('bots.list', { includeArchived: false });
    expect(bots.find((b) => b.name === 'Grace')).toMatchObject({
      role: 'Writer',
      instructions: 'Write release notes.',
      providerId: 'fake',
    });
    expect(
      (await team.command(ada.botId, ['bot', 'create', '--name', 'grace'], '')).output,
    ).toMatch(/already called/);
    // The chief gives Linus a routine.
    const given = await team.command(
      ada.botId,
      [
        'routine',
        'add',
        '--bot',
        'Linus',
        '--name',
        'Nightly build',
        '--every',
        'daily',
        '--at',
        '23:00',
        '--',
        'build',
      ],
      '',
    );
    expect(given.output).toMatch(/made for Linus/);
    expect(await t.call('routines.list', { botId: linus.botId })).toHaveLength(1);
    // Deleting the chief leaves the team without one.
    await t.call('bots.delete', { botId: ada.botId, eraseFiles: true });
    expect((await t.call('settings.get', {})).chiefBotId).toBeNull();
  });
});
