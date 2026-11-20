import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Item, ToolCallItem, Turn } from '../../../src/shared/model';
import { Database } from '../../../src/main/storage/database';
import { Store } from '../../../src/main/storage/store';
import { createFakeBot, createTestCore, fakeAgentPath, removeDir, type TestCore } from './harness';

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

function lastTurn(t: TestCore, conversationId: string): Turn | undefined {
  return t.events
    .of('turn.changed')
    .map((e) => e.turn)
    .filter((turn) => turn.conversationId === conversationId)
    .at(-1);
}

async function waitForTurnEnd(
  t: TestCore,
  conversationId: string,
  turnId: string,
  timeoutMs = 15_000,
): Promise<Turn> {
  await t.events.waitFor(
    () => {
      const turn = t.events
        .of('turn.changed')
        .map((e) => e.turn)
        .filter((x) => x.id === turnId)
        .at(-1);
      return turn !== undefined && ['completed', 'cancelled', 'failed'].includes(turn.state);
    },
    timeoutMs,
    `turn ${turnId} to end`,
  );
  const turn = lastTurn(t, conversationId);
  if (!turn) throw new Error('no turn');
  return turn;
}

async function send(
  t: TestCore,
  conversationId: string,
  text: string,
): Promise<{ turn: Turn; items: Item[] }> {
  const { turn } = await t.call('conversations.send', { conversationId, text });
  const ended = await waitForTurnEnd(t, conversationId, turn.id);
  const { items } = await t.call('conversations.items', {
    conversationId,
    beforeSeq: null,
    limit: 1000,
  });
  return { turn: ended, items: items.filter((i) => i.turnId === turn.id) };
}

function botText(items: Item[]): string {
  return items.flatMap((i) => (i.type === 'bot-message' ? [i.text] : [])).join('');
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Expected a value');
  return value;
}

describe('paths shown for a local computer', () => {
  it('shows computer paths, never the folder on this machine, wherever the agent names a file', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t, { autonomy: 'full' });
    const { turn, items } = await send(t, conversationId, 'paths');
    expect(turn.state).toBe('completed');
    const tool = (id: string): ToolCallItem =>
      must(items.find((i): i is ToolCallItem => i.type === 'tool-call' && i.toolCallId === id));
    expect(tool('path-edit')).toMatchObject({
      title: 'Edit /src/app.ts',
      input: '/src/app.ts',
      output: 'Wrote /src/app.ts',
      locations: [{ path: '/src/app.ts', line: 3 }],
    });
    expect(tool('path-edit').diffs[0]?.path).toBe('/src/app.ts');
    expect(tool('path-slashless').title).toBe('/src/app.ts');
    expect(tool('path-run')).toMatchObject({ title: 'Run pwd in /', input: 'cd / && pwd' });
    expect(tool('path-run').terminalOutput?.trim()).toBe('/');
    const notice = items.find((i) => i.type === 'notice');
    expect(notice).toMatchObject({ message: 'Saved: Saved to /' });
    // Streamed text, including a path that arrived one character at a time.
    expect(botText(items)).toBe('I changed /src/app.ts in /. See /src/app.ts.');
    // Nothing the interface was sent names the host folder.
    const sent = JSON.stringify(t.events.of('item.upsert'));
    expect(sent).not.toContain(t.dataDir);
    expect(JSON.stringify(items)).not.toContain(t.dataDir);
  });
});

describe('ACP client against the fake agent', () => {
  it('streams a plain reply, records usage and names the conversation', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn, items } = await send(t, conversationId, 'hello there');
    expect(turn.state).toBe('completed');
    expect(turn.stopReason).toBe('end_turn');
    expect(turn.usage).toMatchObject({
      contextUsed: 1234,
      contextSize: 200000,
      costCurrency: 'USD',
      // The tokens the agent reported for the turn, with who answered.
      inputTokens: 1200 + 'hello there'.length,
      outputTokens: 340,
      cacheReadTokens: 5000,
      cacheWriteTokens: 0,
      providerId: 'fake',
    });
    const summary = await t.call('usage.summary', { days: 7 });
    expect(summary.total).toMatchObject({ turns: 1, unreportedTurns: 0, outputTokens: 340 });
    expect(summary.byBot).toHaveLength(1);
    // The fake agent's model has no price until the person gives one.
    expect(summary.total.estimatedCost).toBe(0);
    const model = summary.byModel[0]?.model;
    if (model) {
      await t.call('usage.setPrice', {
        model,
        price: { input: 1, output: 10, cacheRead: 0.1, cacheWrite: 1.25 },
      });
      const priced = await t.call('usage.summary', { days: null });
      expect(priced.total.estimatedCost).toBeGreaterThan(0);
    }
    expect(items.map((i) => i.type)).toEqual(['user-message', 'bot-message']);
    expect(botText(items)).toBe('You said: hello there');
    const conversation = await t.call('conversations.get', { conversationId });
    expect(conversation.title).toBe('hello there');
    expect(conversation.agentSessionId).toMatch(/^fake-/);
  });

  it('batches a long stream into few events, in seq order, and persists it', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { items } = await send(t, conversationId, 'stream words=3000 delay=1 chunk=3');
    const text = botText(items);
    expect(text.split(/\s+/).length).toBeGreaterThan(2900);

    const upserts = t.events.of('item.upsert').filter((e) => e.conversationId === conversationId);
    // 1000 chunks must not become 1000 events.
    expect(upserts.length).toBeLessThan(400);
    // Rebuild the message from the events alone: same text as stored.
    let rebuilt = '';
    let lastSeq = -1;
    for (const event of upserts) {
      for (const change of event.changes) {
        const seq = change.op === 'upsert' ? change.item.seq : change.seq;
        expect(seq).toBeGreaterThanOrEqual(lastSeq);
        lastSeq = seq;
        if (change.op === 'upsert' && change.item.type === 'bot-message')
          rebuilt = change.item.text;
        if (change.op === 'append') rebuilt += change.text;
      }
    }
    expect(rebuilt).toBe(text);
    // The turn's completion is delivered after its last item change.
    const lastUpsert = t.events.events.findLastIndex((e) => e.name === 'item.upsert');
    const completed = t.events.events.findIndex(
      (e) => e.name === 'turn.changed' && (e.payload as { turn: Turn }).turn.state === 'completed',
    );
    expect(completed).toBeGreaterThan(lastUpsert);
  });

  it('records thoughts and a plan', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const thought = await send(t, conversationId, 'think');
    expect(thought.items.map((i) => i.type)).toEqual(['user-message', 'thought', 'bot-message']);

    const plan = await send(t, conversationId, 'plan');
    const plans = plan.items.filter((i) => i.type === 'plan');
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      entries: [
        { content: 'Read the brief', status: 'completed', priority: 'high' },
        { content: 'Write the draft', status: 'completed' },
        { content: 'Check the draft', status: 'completed' },
      ],
    });
  });

  it('normalises tool calls of every kind, with diffs and terminal output', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t, { autonomy: 'full' });
    const { turn, items } = await send(t, conversationId, 'tools');
    expect(turn.state).toBe('completed');
    const tools = items.filter((i): i is ToolCallItem => i.type === 'tool-call');
    const byId = new Map(tools.map((tool) => [tool.toolCallId, tool]));
    expect([...byId.keys()].sort()).toEqual(
      [
        'delete-1',
        'edit-1',
        'exec-1',
        'fetch-1',
        'move-1',
        'other-1',
        'read-1',
        'search-1',
        'think-1',
      ].sort(),
    );
    expect(byId.get('read-1')).toMatchObject({
      kind: 'read',
      status: 'completed',
      output: '# Readme\n',
      input: 'README.md',
    });
    expect(byId.get('edit-1')?.diffs).toHaveLength(2);
    expect(byId.get('edit-1')?.diffs[1]).toMatchObject({ oldText: null, newText: 'export {};\n' });
    expect(byId.get('fetch-1')).toMatchObject({ kind: 'fetch', status: 'failed' });
    expect(byId.get('other-1')).toMatchObject({ kind: 'other' });
    expect(byId.get('exec-1')).toMatchObject({ kind: 'execute', status: 'completed' });
    expect(byId.get('exec-1')?.terminalOutput).toContain('hello from the terminal');
    expect(botText(items)).toContain('exited with 2');
  });

  it('asks before a command when autonomy is ask, and continues once allowed', async () => {
    const t = setup();
    const { conversationId, botId } = await createFakeBot(t);
    const { turn } = await t.call('conversations.send', { conversationId, text: 'permission' });
    await t.events.waitFor(
      () => lastTurn(t, conversationId)?.state === 'waiting-approval',
      10_000,
      'approval',
    );
    expect(t.events.of('bot.activity').at(-1)?.activity).toEqual({
      botId,
      state: 'waiting',
      conversationId,
    });
    const [approval] = await t.call('approvals.list', {});
    expect(approval).toMatchObject({
      toolKind: 'execute',
      title: 'Run rm -rf build',
      state: 'pending',
    });
    expect(approval?.options.map((o) => o.kind)).toEqual([
      'allow-once',
      'allow-always',
      'deny-once',
    ]);

    await expect(
      t.call('approvals.respond', { approvalId: must(approval).id, optionId: 'nope' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    const answered = await t.call('approvals.respond', {
      approvalId: must(approval).id,
      optionId: 'allow',
    });
    expect(answered.state).toBe('answered');
    const ended = await waitForTurnEnd(t, conversationId, turn.id);
    expect(ended.state).toBe('completed');
    const { items } = await t.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 100,
    });
    expect(botText(items)).toBe('Permission granted (allow).');
    expect(items.find((i) => i.type === 'approval-request')).toMatchObject({
      state: 'answered',
      chosenOptionId: 'allow',
    });
    expect(t.events.of('bot.activity').at(-1)?.activity.state).toBe('idle');
    await expect(
      t.call('approvals.respond', { approvalId: must(approval).id, optionId: 'allow' }),
    ).rejects.toMatchObject({ code: 'APPROVAL_CLOSED' });
  });

  it('tells the agent when the person denies', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn } = await t.call('conversations.send', { conversationId, text: 'permission' });
    await t.events.waitFor(() => lastTurn(t, conversationId)?.state === 'waiting-approval');
    const [approval] = await t.call('approvals.list', {});
    await t.call('approvals.respond', { approvalId: must(approval).id, optionId: 'reject' });
    await waitForTurnEnd(t, conversationId, turn.id);
    const { items } = await t.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 100,
    });
    expect(botText(items)).toBe('Permission denied, so I did nothing.');
  });

  it('does not ask when autonomy is full', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t, { autonomy: 'full' });
    const { items } = await send(t, conversationId, 'permission');
    expect(items.some((i) => i.type === 'approval-request')).toBe(false);
    expect(botText(items)).toBe('Permission granted (allow).');
  });

  it('serves file reads and writes inside the computer only', async () => {
    const t = setup();
    const { conversationId, computerId } = await createFakeBot(t);
    const { items } = await send(t, conversationId, 'files');
    expect(botText(items)).toBe('Files: wrote, read "line two", outside refused.');
    const computer = await t.call('computers.get', { computerId });
    expect(readFileSync(path.join(must(computer.localPath), 'notes.txt'), 'utf8')).toBe(
      'line one\nline two\nline three\n',
    );
  });

  it('fails the turn with a notice when the agent reports an error', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn, items } = await send(t, conversationId, 'error');
    expect(turn.state).toBe('failed');
    expect(turn.error?.code).toBe('AGENT_ERROR');
    expect(items.at(-1)).toMatchObject({ type: 'notice', level: 'error', code: 'AGENT_ERROR' });
  });

  it('fails the turn when the agent crashes, then recovers on the next message', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    await send(t, conversationId, 'hello');
    const crashed = await send(t, conversationId, 'crash');
    expect(crashed.turn.state).toBe('failed');
    expect(crashed.turn.error?.code).toBe('AGENT_CRASHED');
    expect(botText(crashed.items)).toBe('I am about to crash. ');
    // A new process loads the same session. The agent died before saving the crashing prompt,
    // so its own history has one earlier prompt.
    const next = await send(t, conversationId, 'remember');
    expect(next.turn.state).toBe('completed');
    expect(botText(next.items)).toBe('This session has 1 earlier prompts.');
  });

  it('cancels a turn the agent honours', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn } = await t.call('conversations.send', {
      conversationId,
      text: 'slow seconds=30',
    });
    await t.events.waitFor(() => lastTurn(t, conversationId)?.state === 'running');
    await t.events.waitFor(() =>
      t.events
        .of('item.upsert')
        .some((e) => e.changes.some((c) => c.op === 'upsert' && c.item.type === 'bot-message')),
    );
    const started = performance.now();
    await t.call('conversations.cancel', { conversationId });
    const ended = await waitForTurnEnd(t, conversationId, turn.id);
    expect(ended.state).toBe('cancelled');
    expect(performance.now() - started).toBeLessThan(700);
    await expect(t.call('conversations.cancel', { conversationId })).rejects.toMatchObject({
      code: 'NO_TURN_IN_PROGRESS',
    });
    // The same agent process keeps serving.
    const next = await send(t, conversationId, 'remember');
    expect(next.turn.state).toBe('completed');
  });

  it('kills an agent that ignores cancel, after the grace period', async () => {
    const t = setup({ timeouts: { cancelGraceMs: 500 } });
    const { conversationId } = await createFakeBot(t);
    const { turn } = await t.call('conversations.send', { conversationId, text: 'hang' });
    await t.events.waitFor(() =>
      t.events
        .of('item.upsert')
        .some((e) => e.changes.some((c) => c.op === 'upsert' && c.item.type === 'bot-message')),
    );
    const started = performance.now();
    await t.call('conversations.cancel', { conversationId });
    const ended = await waitForTurnEnd(t, conversationId, turn.id);
    const elapsed = performance.now() - started;
    expect(ended.state).toBe('cancelled');
    expect(elapsed).toBeGreaterThanOrEqual(450);
    expect(elapsed).toBeLessThan(5000);
    const { items } = await t.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 100,
    });
    expect(items.at(-1)).toMatchObject({
      type: 'notice',
      message: 'The bot did not stop in time, so Kozmo stopped its program.',
    });
    const next = await send(t, conversationId, 'remember');
    expect(next.turn.state).toBe('completed');
  });

  it('fails a turn whose agent goes silent', async () => {
    const t = setup({ timeouts: { inactivityMs: 700 } });
    const { conversationId } = await createFakeBot(t);
    const { turn } = await send(t, conversationId, 'hang');
    expect(turn.state).toBe('failed');
    expect(turn.error?.code).toBe('AGENT_TIMEOUT');
  });

  it('withdraws a pending approval on cancel', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn } = await t.call('conversations.send', { conversationId, text: 'permission' });
    await t.events.waitFor(() => lastTurn(t, conversationId)?.state === 'waiting-approval');
    await t.call('conversations.cancel', { conversationId });
    const ended = await waitForTurnEnd(t, conversationId, turn.id);
    expect(ended.state).toBe('cancelled');
    expect(await t.call('approvals.list', {})).toEqual([]);
    const { items } = await t.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 100,
    });
    expect(items.find((i) => i.type === 'approval-request')).toMatchObject({ state: 'cancelled' });
  });

  it('refuses a second message while a turn runs', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    await t.call('conversations.send', { conversationId, text: 'slow seconds=5' });
    await expect(
      t.call('conversations.send', { conversationId, text: 'again' }),
    ).rejects.toMatchObject({ code: 'TURN_IN_PROGRESS' });
    await t.call('conversations.cancel', { conversationId });
  });

  it('gives the agent the bot instructions and model', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t, {
      name: 'Grace',
      role: 'Archivist',
      instructions: 'Keep things tidy.',
      model: 'fake-large',
    });
    const system = await send(t, conversationId, 'system');
    expect(botText(system.items)).toContain('You are Grace, Archivist.');
    expect(botText(system.items)).toContain('Keep things tidy.');
    expect(botText(system.items)).toContain('MEMORY.md');
    const model = await send(t, conversationId, 'model');
    expect(botText(model.items)).toBe('Model: fake-large');
  });

  it('takes the session title from the agent and shows notices', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    await send(t, conversationId, 'title to=Quarterly');
    expect((await t.call('conversations.get', { conversationId })).title).toBe('Quarterly');
    const notice = await send(t, conversationId, 'notice');
    expect(notice.items.find((i) => i.type === 'notice')).toMatchObject({
      level: 'warning',
      message: 'Heads up: This is a notice.',
    });
  });

  it('loads the agent session after the app restarts', async () => {
    const first = setup();
    const { conversationId } = await createFakeBot(first);
    await send(first, conversationId, 'hello');
    await first.close();

    const second = setup({ dataDir: first.dataDir });
    const items = await second.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 100,
    });
    expect(items.items.map((i) => i.type)).toEqual(['user-message', 'bot-message']);
    const next = await send(second, conversationId, 'remember');
    expect(botText(next.items)).toBe('This session has 1 earlier prompts.');
    // History replayed by session/load was not added to the transcript again.
    const after = await second.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 100,
    });
    expect(after.items).toHaveLength(4);
  });

  it('ends turns left open by a crash of the app', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    await t.close();
    const store = new Store(Database.open(path.join(t.dataDir, 'kozmo.db')));
    store.saveTurn({
      id: 'open-turn',
      conversationId,
      state: 'running',
      stopReason: null,
      usage: null,
      error: null,
      startedAt: 1,
      endedAt: null,
    });
    store.db.close();

    const again = setup({ dataDir: t.dataDir });
    const turns = await again.call('conversations.turns', { conversationId });
    expect(turns.find((x) => x.id === 'open-turn')).toMatchObject({
      state: 'cancelled',
      error: { code: 'APP_CLOSING' },
    });
    const { items } = await again.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 10,
    });
    expect(items.at(-1)).toMatchObject({ type: 'notice', code: 'APP_CLOSING' });
  });

  it('keeps what a hostile agent sends within what storage can read back, even after a crash', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn } = await t.call('conversations.send', { conversationId, text: 'oversize' });
    await t.events.waitFor(
      () => lastTurn(t, conversationId)?.state === 'waiting-approval',
      10_000,
      'approval',
    );
    // What a crash right now would leave behind must be readable at the next start.
    const store = new Store(Database.open(path.join(t.dataDir, 'kozmo.db')));
    try {
      expect(store.listUnfinishedTurns().map((x) => x.id)).toEqual([turn.id]);
      const [pending] = store.listPendingApprovals();
      expect(pending?.options.map((o) => o.id)).toEqual(['allow']);
    } finally {
      store.db.close();
    }
    const [approval] = await t.call('approvals.list', {});
    expect(must(approval).title.length).toBeLessThanOrEqual(2000);
    await t.call('approvals.respond', { approvalId: must(approval).id, optionId: 'allow' });
    expect((await waitForTurnEnd(t, conversationId, turn.id)).state).toBe('completed');
    const turns = await t.call('conversations.turns', { conversationId });
    expect(turns.at(-1)?.usage?.costCurrency?.length).toBeLessThanOrEqual(10);
    const { items } = await t.call('conversations.items', {
      conversationId,
      beforeSeq: null,
      limit: 100,
    });
    const tool = items.find((i): i is ToolCallItem => i.type === 'tool-call');
    expect(must(tool).title.length).toBeLessThanOrEqual(2000);
    const plan = items.find((i) => i.type === 'plan');
    expect(plan?.type === 'plan' && plan.entries.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(plan).length).toBeLessThan(1_000_000);
    const edits = items.find((i): i is ToolCallItem => i.type === 'tool-call' && i.kind === 'edit');
    expect(JSON.stringify(edits).length).toBeLessThan(1_000_000);
    // A blank title from the agent does not replace the conversation's.
    expect((await t.call('conversations.get', { conversationId })).title).toBe('oversize');
  });

  it('bounds the output and the number of terminals an agent can hold', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn, items } = await send(t, conversationId, 'flood');
    expect(turn.state).toBe('completed');
    const [, kept, opened] = /kept (\d+) opened (\d+)/.exec(botText(items)) ?? [];
    expect(Number(kept)).toBeGreaterThan(0);
    expect(Number(kept)).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(Number(opened)).toBeLessThanOrEqual(32);
  }, 60_000);

  it('keeps a reply of a few megabytes to a size the transcript can carry', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn, items } = await send(t, conversationId, 'huge');
    expect(turn.state).toBe('completed');
    const text = botText(items);
    expect(text.length).toBeGreaterThan(500_000);
    expect(text.length).toBeLessThanOrEqual(1_000_100);
    expect(text.endsWith('…')).toBe(true);
  }, 60_000);

  it.skipIf(process.platform === 'win32')(
    'never overwrites the person’s own AGENTS.md in a folder they picked for a local bot',
    async () => {
      const folder = mkdtempSync(path.join(tmpdir(), 'kozmo-project-'));
      const bin = mkdtempSync(path.join(tmpdir(), 'kozmo-bin-'));
      writeFileSync(path.join(folder, 'AGENTS.md'), 'The person’s own notes.\n');
      // An `opencode` that is the fake agent.
      const shim = path.join(bin, 'opencode');
      writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${fakeAgentPath}"\n`);
      chmodSync(shim, 0o755);
      const savedPath = process.env['PATH'];
      process.env['PATH'] = `${bin}${path.delimiter}${savedPath ?? ''}`;
      try {
        const t = setup({
          platform: { pickFolder: () => Promise.resolve(folder) },
          core: { findProgram: (name) => (name === 'opencode' ? shim : null) },
        });
        const picked = await t.call('system.pickFolder', { title: null });
        const { conversationId } = await createFakeBot(t, {
          providerId: 'opencode',
          computer: { kind: 'local', folderToken: must(picked).folderToken },
        });
        const { turn, items } = await send(t, conversationId, 'system');
        expect(turn.state).toBe('completed');
        expect(readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toBe(
          'The person’s own notes.\n',
        );
        // The brief still reaches the agent, with the message.
        expect(botText(items)).toContain('You said:');
        expect(botText(items)).toContain('You are Ada');
      } finally {
        process.env['PATH'] = savedPath;
        removeDir(folder);
        removeDir(bin);
      }
    },
  );

  it('cancels running turns and stops agents on shutdown', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn } = await t.call('conversations.send', { conversationId, text: 'hang' });
    await t.events.waitFor(() => lastTurn(t, conversationId)?.state === 'running');
    await t.close();
    const final = t.events
      .of('turn.changed')
      .map((e) => e.turn)
      .filter((x) => x.id === turn.id)
      .at(-1);
    expect(final?.state).toBe('cancelled');
  });
});

describe('Core API', () => {
  it('rejects invalid input before any handler runs', async () => {
    const t = setup();
    await expect(t.call('bots.get', { botId: '../etc' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await expect(t.call('bots.list', {} as never)).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      t.call('computers.files.read', { computerId: 'x', path: '/../a', maxBytes: 10 }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('refuses unsafe links', async () => {
    const opened: string[] = [];
    const t = setup({
      platform: {
        openExternal: (url) => {
          opened.push(url);
          return Promise.resolve();
        },
      },
    });
    await t.call('app.openExternal', { url: 'https://example.com/a' });
    await expect(t.call('app.openExternal', { url: 'file:///etc/passwd' })).rejects.toMatchObject({
      code: 'UNSAFE_URL',
    });
    await expect(t.call('app.openExternal', { url: 'javascript:alert(1)' })).rejects.toMatchObject({
      code: 'UNSAFE_URL',
    });
    expect(opened).toEqual(['https://example.com/a']);
  });

  it('manages bots, memory, files and archived state', async () => {
    const t = setup();
    const { botId, conversationId, computerId } = await createFakeBot(t);
    expect((await t.call('bots.get', { botId })).autonomy).toBe('ask');
    await t.call('bots.memory.write', { botId, text: '# Memory\n' });
    expect((await t.call('bots.memory.read', { botId })).text).toBe('# Memory\n');
    await t.call('computers.files.write', { computerId, path: '/docs/a.txt', text: 'hi' });
    expect(
      (await t.call('computers.files.list', { computerId, path: '/' })).map((e) => e.name),
    ).toEqual(['docs', 'MEMORY.md']);
    expect(
      await t.call('computers.files.read', { computerId, path: '/docs/a.txt', maxBytes: 100 }),
    ).toMatchObject({ encoding: 'text', content: 'hi' });

    await t.call('conversations.archive', { conversationId });
    await expect(t.call('conversations.send', { conversationId, text: 'x' })).rejects.toMatchObject(
      { code: 'CONVERSATION_ARCHIVED' },
    );
    await t.call('bots.archive', { botId });
    expect(await t.call('bots.list', { includeArchived: false })).toEqual([]);
    const computer = await t.call('computers.get', { computerId });
    await t.call('bots.delete', { botId, eraseFiles: true });
    expect(existsSync(must(computer.localPath))).toBe(false);
    await expect(t.call('bots.get', { botId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('says plainly when a container bot has no engine to run on', async () => {
    const t = setup();
    const bot = await t.call('bots.create', {
      name: 'Box',
      avatar: { body: 'round', face: 'smile', palette: 'ocean', accessory: 'none' },
      role: '',
      instructions: '',
      providerId: 'custom',
      model: null,
      autonomy: null,
      computer: { kind: 'container', image: null },
      agentCommand: { command: 'agent', args: [], env: {} },
    });
    expect(bot.autonomy).toBe('full');
    const engine = await t.call('computers.engine', {});
    expect(engine.state).toBe('missing');
    expect(engine.installHint).toMatch(/Docker|Podman/);
    const conversation = await t.call('conversations.create', { botId: bot.id, title: null });
    const { turn } = await t.call('conversations.send', {
      conversationId: conversation.id,
      text: 'hello',
    });
    await t.events.waitFor(() =>
      t.events.of('turn.changed').some((e) => e.turn.id === turn.id && e.turn.state === 'failed'),
    );
    const failed = t.events
      .of('turn.changed')
      .find((e) => e.turn.id === turn.id && e.turn.state === 'failed');
    expect(failed?.turn.error?.code).toBe('ENGINE_MISSING');
    await expect(
      t.call('connections.signIn.start', {
        providerId: 'custom',
        method: 'subscription',
        cols: 80,
        rows: 24,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('runs a custom agent command', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t, {
      providerId: 'custom',
      agentCommand: {
        command: process.execPath,
        args: [path.resolve('tests/fake-agent/agent.mjs')],
        env: {},
      },
    });
    const { items } = await send(t, conversationId, 'hi custom');
    expect(botText(items)).toBe('You said: hi custom');
  });

  it('reports a custom agent that cannot start', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t, {
      providerId: 'custom',
      agentCommand: { command: path.resolve('does-not-exist'), args: [], env: {} },
    });
    const { turn, items } = await send(t, conversationId, 'hi');
    expect(turn.state).toBe('failed');
    expect(turn.error?.code).toBe('AGENT_START_FAILED');
    expect(items.at(-1)).toMatchObject({ type: 'notice', code: 'AGENT_START_FAILED' });
  });

  it('opens a terminal on a local computer', async () => {
    const t = setup();
    const { computerId } = await createFakeBot(t);
    const terminal = await t.call('computers.openTerminal', { computerId, cols: 80, rows: 24 });
    expect(terminal.tty).toBe(false);
    await t.call('terminals.write', {
      terminalId: terminal.id,
      data: process.platform === 'win32' ? 'echo kozmo-terminal\r\n' : 'echo kozmo-terminal\n',
    });
    await t.events.waitFor(
      () => t.events.of('terminal.data').some((e) => e.data.includes('kozmo-terminal')),
      10_000,
      'terminal output',
    );
    await t.call('terminals.close', { terminalId: terminal.id });
    await t.events.waitFor(
      () => t.events.of('terminal.exit').length === 1,
      10_000,
      'terminal exit',
    );
  });
});

describe('protocol errors', () => {
  it('fails the turn when the agent breaks the protocol, and keeps working', async () => {
    const t = setup();
    const { conversationId } = await createFakeBot(t);
    const { turn } = await send(t, conversationId, 'garbage');
    expect(turn.state).toBe('failed');
    expect(turn.error?.code).toBe('AGENT_PROTOCOL');
    const next = await send(t, conversationId, 'hello after garbage');
    expect(next.turn.state).toBe('completed');
  });
});
